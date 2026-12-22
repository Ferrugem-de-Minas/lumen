//! Terminal local (PTY) com KUBECONFIG apontando só para o cluster escolhido.

use super::pty;
use crate::application::ports::{LocalShell, Shell};
use crate::domain::AppResult;
use portable_pty::CommandBuilder;
use std::path::Path;

pub struct SystemShell;

impl LocalShell for SystemShell {
    fn open(&self, kubeconfig: Option<&Path>, namespace: Option<&str>) -> AppResult<Box<dyn Shell>> {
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
        Ok(Box::new(pty::spawn(cmd, false)?))
    }
}
