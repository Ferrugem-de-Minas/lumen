use std::collections::HashMap;
use std::sync::Arc;

use parking_lot::Mutex;

use super::ports::{CredentialPlugins, PluginLogin};
use super::{now_secs, PromptService};
use crate::domain::prompt::{Asking, PromptKind};
use crate::domain::settings::Settings;
use crate::domain::AppResult;

/// Renova um pouco antes de vencer, para um pedido demorado não falhar no meio.
const MARGIN: i64 = 60;

#[derive(Default)]
struct Slot {
    login: Option<PluginLogin>,
    generation: u64,
}

/// Logins feitos por plugins de credenciais que fazem perguntas (MFA, senha).
pub struct LoginService {
    plugins: Arc<dyn CredentialPlugins>,
    prompts: Arc<PromptService>,
    slots: Mutex<HashMap<String, Arc<tokio::sync::Mutex<Slot>>>>,
}

impl LoginService {
    pub fn new(plugins: Arc<dyn CredentialPlugins>, prompts: Arc<PromptService>) -> Self {
        Self { plugins, prompts, slots: Default::default() }
    }

    fn slot(&self, context: &str) -> Arc<tokio::sync::Mutex<Slot>> {
        self.slots.lock().entry(context.to_string()).or_default().clone()
    }

    /// A credencial vigente e o número dela, que muda a cada login novo.
    pub async fn ensure(&self, settings: &Settings, context: &str, title: &str, interactive: bool) -> AppResult<(PluginLogin, u64)> {
        let slot = self.slot(context);
        let mut s = slot.lock().await;
        if let Some(l) = s.login.as_ref().filter(|l| l.expires_at.is_none_or(|t| t > now_secs() + MARGIN)) {
            return Ok((l.clone(), s.generation));
        }
        let (shell, read) = self.plugins.prepare(settings, context)?;
        let asking = if interactive { Asking::Show } else { Asking::GiveUp };
        self.prompts.run(context, PromptKind::Login, title.to_string(), shell, asking, std::future::pending()).await?;
        let login = read()?;
        s.login = Some(login.clone());
        s.generation += 1;
        Ok((login, s.generation))
    }

    /// O cluster recusou a credencial: o próximo uso faz login de novo.
    pub fn forget(&self, context: &str) {
        self.slots.lock().remove(context);
    }
}
