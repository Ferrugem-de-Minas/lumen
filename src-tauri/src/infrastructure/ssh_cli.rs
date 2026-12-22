//! Túnel pelo `ssh` do computador: valem o ~/.ssh/config, o agent, as chaves e o known_hosts da pessoa.

use super::kubeconfig::expand_home;
use super::pty;
use crate::application::ports::{Shell, SshClient};
use crate::domain::ssh::SshBastion;
use crate::domain::{AppError, AppResult};
use async_trait::async_trait;
use portable_pty::CommandBuilder;
use std::time::Duration;
use tokio::net::TcpStream;

pub struct SystemSsh;

#[async_trait]
impl SshClient for SystemSsh {
    fn free_port(&self) -> AppResult<u16> {
        Ok(std::net::TcpListener::bind(("127.0.0.1", 0))?.local_addr()?.port())
    }

    fn tunnel(&self, bastion: &SshBastion, local_port: u16, batch: bool) -> AppResult<Box<dyn Shell>> {
        let ssh = which::which("ssh").map_err(|_| AppError::new("ssh", crate::i18n::tr("O programa ssh não está instalado neste computador", "The ssh program is not installed on this computer")))?;
        let bastion = SshBastion { identity_file: bastion.identity_file.as_deref().map(|k| expand_home(k.trim()).display().to_string()), ..bastion.clone() };
        let mut cmd = CommandBuilder::new(ssh);
        cmd.args(bastion.args(local_port, batch));
        // As mensagens em inglês, porque o app reconhece as que pedem uma resposta.
        cmd.env("LC_ALL", "C");
        cmd.env("TERM", "xterm-256color");
        if let Some(home) = dirs::home_dir() {
            cmd.cwd(home);
        }
        Ok(Box::new(pty::spawn(cmd, true)?))
    }

    async fn listening(&self, local_port: u16) {
        while TcpStream::connect(("127.0.0.1", local_port)).await.is_err() {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }
}
