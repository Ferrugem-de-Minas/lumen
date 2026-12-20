//! Shell em container (exec) e no nó (pod privilegiado com nsenter, como o
//! Lens/Freelens fazem).

use crate::application::ports::{PodShell, Shell, TerminalIo};
use crate::domain::{AppError, AppResult};
use async_trait::async_trait;
use futures::SinkExt;
use k8s_openapi::api::core::v1::Pod;
use kube::api::{Api, AttachParams, AttachedProcess, DeleteParams, PostParams, TerminalSize};
use kube::runtime::wait::{await_condition, conditions};
use kube::Client;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

fn tty(container: Option<String>) -> AttachParams {
    AttachParams { container, stdin: true, stdout: true, stderr: false, tty: true, ..Default::default() }
}

/// Liga o processo remoto ao terminal, até um dos lados fechar.
async fn pump(proc: &mut AttachedProcess, io: TerminalIo, greeting: &[u8]) -> AppResult<()> {
    let TerminalIo { mut input, mut resize, cancel, output } = io;
    let mut stdin = proc.stdin().ok_or_else(|| AppError::msg(crate::i18n::tr("sem stdin", "no stdin")))?;
    let mut stdout = proc.stdout().ok_or_else(|| AppError::msg(crate::i18n::tr("sem stdout", "no stdout")))?;
    let mut size = proc.terminal_size();
    let reader = tokio::spawn(async move {
        let mut buf = vec![0u8; 16 * 1024];
        loop {
            match stdout.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => output(&buf[..n]),
            }
        }
    });
    if !greeting.is_empty() {
        let _ = stdin.write_all(greeting).await;
    }
    loop {
        tokio::select! {
            _ = cancel.cancelled() => { proc.abort(); break; }
            Some(data) = input.recv() => { if stdin.write_all(&data).await.is_err() { break; } }
            Some((cols, rows)) = resize.recv() => {
                if let Some(s) = size.as_mut() {
                    let _ = s.send(TerminalSize { width: cols, height: rows }).await;
                }
            }
            _ = async { while !reader.is_finished() { tokio::time::sleep(Duration::from_millis(100)).await } } => break,
        }
    }
    Ok(())
}

/// Exec em um container de pod com TTY.
pub struct ContainerShell {
    pub client: Client,
    pub shell: PodShell,
}

#[async_trait]
impl Shell for ContainerShell {
    async fn run(self: Box<Self>, io: TerminalIo) -> AppResult<()> {
        let PodShell { namespace, pod, container, command } = self.shell;
        let api: Api<Pod> = Api::namespaced(self.client, &namespace);
        let mut proc = api.exec(&pod, command, &tty(container)).await?;
        let status = proc.take_status();
        pump(&mut proc, io, b"").await?;
        if let Some(status) = status {
            if let Some(s) = status.await {
                if s.status.as_deref() == Some("Failure") {
                    return Err(AppError::msg(s.message.unwrap_or_else(|| crate::i18n::tr("o processo terminou com erro", "the process ended with an error").into())));
                }
            }
        }
        Ok(())
    }
}

/// Terminal no pod criado por [`open_node`].
pub struct NodeShell {
    pods: Api<Pod>,
    name: String,
}

#[async_trait]
impl Shell for NodeShell {
    async fn run(self: Box<Self>, io: TerminalIo) -> AppResult<()> {
        let result = async {
            let mut proc = self.pods.attach(&self.name, &tty(Some("shell".into()))).await?;
            // O shell já está rodando; um Enter mostra o prompt.
            pump(&mut proc, io, b"\n").await
        }
        .await;
        let _ = self.pods.delete(&self.name, &DeleteParams { grace_period_seconds: Some(0), ..Default::default() }).await;
        result
    }
}

/// Cria um pod privilegiado em kube-system preso ao nó, que entra no namespace do PID 1
/// com nsenter. O pod é apagado ao fechar o terminal.
pub async fn open_node(client: Client, node: &str, image: &str) -> AppResult<NodeShell> {
    use k8s_openapi::api::core::v1::Node;
    let n: Node = Api::<Node>::all(client.clone()).get(node).await?;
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
    Ok(NodeShell { pods: api, name })
}
