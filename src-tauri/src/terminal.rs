//! Terminais: shell em pod (exec), shell no nó (pod privilegiado com nsenter, como
//! o Lens/Freelens fazem) e terminal local com o KUBECONFIG do cluster.

use crate::error::{AppError, AppResult};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use futures::SinkExt;
use k8s_openapi::api::core::v1::Pod;
use kube::api::{Api, AttachParams, DeleteParams, PostParams, TerminalSize};
use kube::runtime::wait::{await_condition, conditions};
use kube::Client;
use parking_lot::Mutex;
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

pub const DATA_EVENT: &str = "lumen://term";
pub const EXIT_EVENT: &str = "lumen://term-exit";

#[derive(Serialize, Clone)]
struct DataMsg<'a> {
    id: &'a str,
    data: String,
}

#[derive(Serialize, Clone)]
struct ExitMsg {
    id: String,
    message: Option<String>,
}

struct Session {
    stdin: mpsc::UnboundedSender<Vec<u8>>,
    resize: mpsc::UnboundedSender<(u16, u16)>,
    cancel: CancellationToken,
}

#[derive(Default)]
pub struct TerminalManager {
    sessions: Arc<Mutex<HashMap<String, Session>>>,
}

fn emit_data(app: &AppHandle, id: &str, bytes: &[u8]) {
    let _ = app.emit(DATA_EVENT, DataMsg { id, data: B64.encode(bytes) });
}

/// Mesmo comando que o Lens usa para abrir shell em containers.
pub fn default_pod_shell() -> Vec<String> {
    vec!["sh".into(), "-c".into(), "clear; (bash || ash || sh)".into()]
}

impl TerminalManager {
    fn register(&self, id: &str) -> (mpsc::UnboundedReceiver<Vec<u8>>, mpsc::UnboundedReceiver<(u16, u16)>, CancellationToken) {
        let (tx, rx) = mpsc::unbounded_channel();
        let (rtx, rrx) = mpsc::unbounded_channel();
        let cancel = CancellationToken::new();
        self.sessions.lock().insert(id.to_string(), Session { stdin: tx, resize: rtx, cancel: cancel.clone() });
        (rx, rrx, cancel)
    }

    pub fn write(&self, id: &str, data: &str) -> AppResult<()> {
        let s = self.sessions.lock();
        let s = s.get(id).ok_or_else(|| AppError::msg(crate::i18n::tr("terminal fechado", "terminal closed")))?;
        let _ = s.stdin.send(data.as_bytes().to_vec());
        Ok(())
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) {
        if let Some(s) = self.sessions.lock().get(id) {
            let _ = s.resize.send((cols, rows));
        }
    }

    pub fn close(&self, id: &str) {
        if let Some(s) = self.sessions.lock().remove(id) {
            s.cancel.cancel();
        }
    }

    /// Exec em um container de pod com TTY.
    pub fn open_pod(
        &self,
        app: AppHandle,
        client: Client,
        ns: String,
        pod: String,
        container: Option<String>,
        command: Option<Vec<String>>,
        cleanup: Option<(Api<Pod>, String)>,
    ) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let (mut rx, mut rrx, cancel) = self.register(&id);
        let sessions = self.sessions.clone();
        let tid = id.clone();
        tauri::async_runtime::spawn(async move {
            let api: Api<Pod> = Api::namespaced(client, &ns);
            let ap = AttachParams { container, stdin: true, stdout: true, stderr: false, tty: true, ..Default::default() };
            let cmd = command.unwrap_or_else(default_pod_shell);
            let result: AppResult<()> = async {
                let mut proc = api.exec(&pod, cmd, &ap).await?;
                let mut stdin = proc.stdin().ok_or_else(|| AppError::msg(crate::i18n::tr("sem stdin", "no stdin")))?;
                let mut stdout = proc.stdout().ok_or_else(|| AppError::msg(crate::i18n::tr("sem stdout", "no stdout")))?;
                let mut size = proc.terminal_size();
                let status = proc.take_status();
                let app2 = app.clone();
                let tid2 = tid.clone();
                let reader = tokio::spawn(async move {
                    let mut buf = vec![0u8; 16 * 1024];
                    loop {
                        match stdout.read(&mut buf).await {
                            Ok(0) | Err(_) => break,
                            Ok(n) => emit_data(&app2, &tid2, &buf[..n]),
                        }
                    }
                });
                loop {
                    tokio::select! {
                        _ = cancel.cancelled() => { proc.abort(); break; }
                        Some(data) = rx.recv() => { if stdin.write_all(&data).await.is_err() { break; } }
                        Some((cols, rows)) = rrx.recv() => {
                            if let Some(s) = size.as_mut() {
                                let _ = s.send(TerminalSize { width: cols, height: rows }).await;
                            }
                        }
                        _ = async { while !reader.is_finished() { tokio::time::sleep(std::time::Duration::from_millis(100)).await } } => break,
                    }
                }
                if let Some(st) = status {
                    if let Some(s) = st.await {
                        if s.status.as_deref() == Some("Failure") {
                            return Err(AppError::msg(s.message.unwrap_or_else(|| crate::i18n::tr("o processo terminou com erro", "the process ended with an error").into())));
                        }
                    }
                }
                Ok(())
            }
            .await;
            if let Some((papi, name)) = cleanup {
                let _ = papi.delete(&name, &DeleteParams::default()).await;
            }
            sessions.lock().remove(&tid);
            let _ = app.emit(EXIT_EVENT, ExitMsg { id: tid, message: result.err().map(|e| crate::error::message_of(&e)) });
        });
        id
    }

    /// Shell no nó: cria um pod privilegiado em kube-system preso ao nó e entra no
    /// namespace do PID 1 com nsenter. O pod é apagado ao fechar o terminal.
    pub async fn open_node(&self, app: AppHandle, client: Client, node: String, image: String) -> AppResult<String> {
        use k8s_openapi::api::core::v1::Node;
        let n: Node = Api::<Node>::all(client.clone()).get(&node).await?;
        let os = n.status.as_ref().and_then(|s| s.node_info.as_ref()).map(|i| i.operating_system.clone()).unwrap_or_default();
        let os_image = n.status.as_ref().and_then(|s| s.node_info.as_ref()).map(|i| i.os_image.clone()).unwrap_or_default();
        if os == "windows" {
            return Err(AppError::msg(crate::i18n::tr("Shell em nó Windows ainda não é suportado", "Shells on Windows nodes are not supported yet")));
        }
        let args: Vec<&str> = if os_image.starts_with("Bottlerocket OS") {
            vec!["-t", "1", "-m", "-u", "-i", "-n", "-p", "--", "apiclient", "exec", "admin", "bash", "-l"]
        } else {
            vec!["-t", "1", "-m", "-u", "-i", "-n", "-p", "--", "sh", "-c", "command -v bash >/dev/null && exec bash -l || exec sh -l"]
        };
        let name = format!("lumen-node-shell-{}", &uuid::Uuid::new_v4().to_string()[..8]);
        let pod: Pod = serde_json::from_value(serde_json::json!({
            "apiVersion": "v1",
            "kind": "Pod",
            "metadata": {"name": name, "namespace": "kube-system", "labels": {"app.kubernetes.io/managed-by": "lumen"}},
            "spec": {
                "nodeName": node,
                "restartPolicy": "Never",
                "terminationGracePeriodSeconds": 0,
                "hostPID": true, "hostIPC": true, "hostNetwork": true,
                "tolerations": [{"operator": "Exists"}],
                "priorityClassName": "system-node-critical",
                "containers": [{
                    "name": "shell", "image": image,
                    "command": ["nsenter"], "args": args,
                    "securityContext": {"privileged": true},
                    "stdin": true, "stdinOnce": true, "tty": true
                }]
            }
        }))?;
        let api: Api<Pod> = Api::namespaced(client.clone(), "kube-system");
        api.create(&PostParams::default(), &pod).await?;
        let wait = tokio::time::timeout(std::time::Duration::from_secs(120), await_condition(api.clone(), &name, conditions::is_pod_running())).await;
        if !matches!(wait, Ok(Ok(_))) {
            let _ = api.delete(&name, &DeleteParams::default()).await;
            return Err(AppError::msg(crate::i18n::tr("O pod de shell do nó não ficou pronto em 2 minutos (imagem, permissão ou PSA?)", "The node shell pod wasn't ready within 2 minutes (image, permission or PSA?)")));
        }
        Ok(self.open_attach(app, client, name, api))
    }

    fn open_attach(&self, app: AppHandle, client: Client, name: String, api: Api<Pod>) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let (mut rx, mut rrx, cancel) = self.register(&id);
        let sessions = self.sessions.clone();
        let tid = id.clone();
        tauri::async_runtime::spawn(async move {
            let attach_api: Api<Pod> = Api::namespaced(client, "kube-system");
            let ap = AttachParams { container: Some("shell".into()), stdin: true, stdout: true, stderr: false, tty: true, ..Default::default() };
            let result: AppResult<()> = async {
                let mut proc = attach_api.attach(&name, &ap).await?;
                let mut stdin = proc.stdin().ok_or_else(|| AppError::msg(crate::i18n::tr("sem stdin", "no stdin")))?;
                let mut stdout = proc.stdout().ok_or_else(|| AppError::msg(crate::i18n::tr("sem stdout", "no stdout")))?;
                let mut size = proc.terminal_size();
                let app2 = app.clone();
                let tid2 = tid.clone();
                let reader = tokio::spawn(async move {
                    let mut buf = vec![0u8; 16 * 1024];
                    loop {
                        match stdout.read(&mut buf).await {
                            Ok(0) | Err(_) => break,
                            Ok(n) => emit_data(&app2, &tid2, &buf[..n]),
                        }
                    }
                });
                // O shell já está rodando; um Enter mostra o prompt.
                let _ = stdin.write_all(b"\n").await;
                loop {
                    tokio::select! {
                        _ = cancel.cancelled() => { proc.abort(); break; }
                        Some(data) = rx.recv() => { if stdin.write_all(&data).await.is_err() { break; } }
                        Some((cols, rows)) = rrx.recv() => {
                            if let Some(s) = size.as_mut() { let _ = s.send(TerminalSize { width: cols, height: rows }).await; }
                        }
                        _ = async { while !reader.is_finished() { tokio::time::sleep(std::time::Duration::from_millis(100)).await } } => break,
                    }
                }
                Ok(())
            }
            .await;
            let _ = api.delete(&name, &DeleteParams { grace_period_seconds: Some(0), ..Default::default() }).await;
            sessions.lock().remove(&tid);
            let _ = app.emit(EXIT_EVENT, ExitMsg { id: tid, message: result.err().map(|e| crate::error::message_of(&e)) });
        });
        id
    }

    /// Terminal local (PTY) com KUBECONFIG apontando só para o cluster escolhido.
    pub fn open_local(&self, app: AppHandle, kubeconfig: Option<PathBuf>, namespace: Option<String>) -> AppResult<String> {
        use portable_pty::{native_pty_system, CommandBuilder, PtySize};
        let pty = native_pty_system();
        let pair = pty
            .openpty(PtySize { rows: 30, cols: 120, pixel_width: 0, pixel_height: 0 })
            .map_err(|e| AppError::msg(format!("pty: {e}")))?;
        #[cfg(windows)]
        let shell = std::env::var("COMSPEC").unwrap_or_else(|_| "powershell.exe".into());
        #[cfg(not(windows))]
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into());
        let mut cmd = CommandBuilder::new(&shell);
        #[cfg(not(windows))]
        cmd.arg("-l");
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("TERM_PROGRAM", "Lumen");
        if let Some(home) = dirs::home_dir() {
            cmd.cwd(home);
        }
        if let Some(k) = &kubeconfig {
            cmd.env("KUBECONFIG", k);
        }
        if let Some(ns) = namespace {
            cmd.env("LUMEN_NAMESPACE", ns);
        }
        let mut child = pair.slave.spawn_command(cmd).map_err(|e| AppError::msg(format!("shell: {e}")))?;
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().map_err(|e| AppError::msg(e.to_string()))?;
        let mut writer = pair.master.take_writer().map_err(|e| AppError::msg(e.to_string()))?;
        let master = pair.master;

        let id = uuid::Uuid::new_v4().to_string();
        let (mut rx, mut rrx, cancel) = self.register(&id);
        let sessions = self.sessions.clone();

        let app_r = app.clone();
        let rid = id.clone();
        std::thread::spawn(move || {
            use std::io::Read;
            let mut buf = vec![0u8; 16 * 1024];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => emit_data(&app_r, &rid, &buf[..n]),
                }
            }
        });
        let tid = id.clone();
        tauri::async_runtime::spawn(async move {
            use std::io::Write;
            loop {
                tokio::select! {
                    _ = cancel.cancelled() => { let _ = child.kill(); break; }
                    Some(d) = rx.recv() => { if writer.write_all(&d).is_err() { break; } let _ = writer.flush(); }
                    Some((cols, rows)) = rrx.recv() => { let _ = master.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }); }
                    _ = tokio::time::sleep(std::time::Duration::from_millis(300)) => {
                        if let Ok(Some(_)) = child.try_wait() { break; }
                    }
                }
            }
            sessions.lock().remove(&tid);
            let _ = app.emit(EXIT_EVENT, ExitMsg { id: tid, message: None });
        });
        Ok(id)
    }
}
