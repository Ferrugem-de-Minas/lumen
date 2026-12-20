//! Terminal local (PTY) com KUBECONFIG apontando só para o cluster escolhido.

use crate::application::ports::{LocalShell, Shell, TerminalIo};
use crate::domain::{AppError, AppResult};
use async_trait::async_trait;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use std::io::{Read, Write};
use std::path::Path;

pub struct SystemShell;

impl LocalShell for SystemShell {
    fn open(&self, kubeconfig: Option<&Path>, namespace: Option<&str>) -> AppResult<Box<dyn Shell>> {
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
        if let Some(k) = kubeconfig {
            cmd.env("KUBECONFIG", k);
        }
        if let Some(ns) = namespace {
            cmd.env("LUMEN_NAMESPACE", ns);
        }
        let child = pair.slave.spawn_command(cmd).map_err(|e| AppError::msg(format!("shell: {e}")))?;
        drop(pair.slave);
        let reader = pair.master.try_clone_reader().map_err(|e| AppError::msg(e.to_string()))?;
        let writer = pair.master.take_writer().map_err(|e| AppError::msg(e.to_string()))?;
        Ok(Box::new(PtyShell { child, master: pair.master, reader, writer }))
    }
}

struct PtyShell {
    child: Box<dyn Child + Send + Sync>,
    master: Box<dyn MasterPty + Send>,
    reader: Box<dyn Read + Send>,
    writer: Box<dyn Write + Send>,
}

#[async_trait]
impl Shell for PtyShell {
    async fn run(self: Box<Self>, io: TerminalIo) -> AppResult<()> {
        let Self { mut child, master, mut reader, mut writer } = *self;
        let TerminalIo { mut input, mut resize, cancel, output } = io;
        std::thread::spawn(move || {
            let mut buf = vec![0u8; 16 * 1024];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => output(&buf[..n]),
                }
            }
        });
        loop {
            tokio::select! {
                _ = cancel.cancelled() => { let _ = child.kill(); break; }
                Some(d) = input.recv() => { if writer.write_all(&d).is_err() { break; } let _ = writer.flush(); }
                Some((cols, rows)) = resize.recv() => { let _ = master.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }); }
                _ = tokio::time::sleep(std::time::Duration::from_millis(300)) => {
                    if let Ok(Some(_)) = child.try_wait() { break; }
                }
            }
        }
        Ok(())
    }
}
