use std::collections::HashMap;
use std::sync::Arc;

use parking_lot::Mutex;

use super::ports::SshClient;
use super::prompt_service::{prompt_needed, Running};
use super::PromptService;
use crate::domain::prompt::{Asking, PromptKind};
use crate::domain::ssh::{needs_answer, SshBastion};
use crate::domain::{AppError, AppResult};

#[derive(Default)]
struct Tunnel {
    /// A porta continua a mesma quando o túnel reabre, para os clientes já montados servirem.
    port: Option<u16>,
    running: Option<Running>,
}

/// Um túnel por servidor SSH, dividido entre os clusters que passam por ele.
pub struct TunnelService {
    ssh: Arc<dyn SshClient>,
    prompts: Arc<PromptService>,
    tunnels: Mutex<HashMap<SshBastion, Arc<tokio::sync::Mutex<Tunnel>>>>,
}

impl TunnelService {
    pub fn new(ssh: Arc<dyn SshClient>, prompts: Arc<PromptService>) -> Self {
        Self { ssh, prompts, tunnels: Default::default() }
    }

    /// Endereço do proxy, abrindo (ou reabrindo) o túnel se for preciso.
    pub async fn ensure(&self, context: &str, bastion: &SshBastion, interactive: bool) -> AppResult<String> {
        bastion.check()?;
        let slot = self.tunnels.lock().entry(bastion.clone()).or_default().clone();
        let mut t = slot.lock().await;
        if let (Some(port), Some(running)) = (t.port, t.running.as_mut()) {
            if running.alive() {
                return Ok(url(port));
            }
        }
        t.running = None;
        let port = match t.port {
            Some(p) => p,
            None => self.ssh.free_port()?,
        };
        // Primeiro sem perguntar nada: com chave no agent, a pessoa não vê janela nenhuma.
        let silent = self.open(context, bastion, port, true, Asking::Never).await;
        let running = match silent {
            Err(e) if needs_answer(e.message()) => {
                if !interactive {
                    return Err(prompt_needed());
                }
                self.open(context, bastion, port, false, Asking::Show).await
            }
            other => other,
        }
        .map_err(|e| {
            // Outro programa pode ter ficado com a porta.
            t.port = None;
            AppError::new(if needs_answer(e.message()) { "auth" } else { "ssh" }, crate::trf!("SSH até {}: {e}", "SSH to {}: {e}", bastion.host))
        })?;
        t.port = Some(port);
        t.running = Some(running);
        Ok(url(port))
    }

    async fn open(&self, context: &str, bastion: &SshBastion, port: u16, batch: bool, asking: Asking) -> AppResult<Running> {
        let shell = self.ssh.tunnel(bastion, port, batch)?;
        self.prompts
            .run(context, PromptKind::Ssh, bastion.host.clone(), shell, asking, self.ssh.listening(port))
            .await?
            .ok_or_else(|| AppError::msg(crate::i18n::tr("o ssh terminou antes de abrir o túnel", "ssh ended before opening the tunnel")))
    }

    pub fn close(&self, bastion: &SshBastion) {
        let Some(slot) = self.tunnels.lock().remove(bastion) else { return };
        // Fora da trava: quem estiver abrindo este túnel agora termina antes.
        let prompts = self.prompts.clone();
        tokio::spawn(async move {
            if let Some(r) = slot.lock().await.running.take() {
                prompts.stop(&r);
            }
        });
    }
}

fn url(port: u16) -> String {
    format!("socks5://127.0.0.1:{port}")
}
