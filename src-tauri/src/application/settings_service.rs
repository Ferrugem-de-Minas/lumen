use std::sync::Arc;

use parking_lot::RwLock;

use super::ports::SettingsStore;
use crate::domain::settings::{Settings, SsoProfile};
use crate::domain::{AppError, AppResult};

/// Preferências em memória, gravadas a cada mudança.
pub struct SettingsService {
    store: Arc<dyn SettingsStore>,
    current: RwLock<Settings>,
}

impl SettingsService {
    pub fn new(store: Arc<dyn SettingsStore>) -> Self {
        let current = RwLock::new(store.load());
        Self { store, current }
    }

    pub fn get(&self) -> Settings {
        self.current.read().clone()
    }

    pub fn update(&self, change: impl FnOnce(&mut Settings)) -> AppResult<Settings> {
        let mut current = self.current.write();
        change(&mut current);
        self.store.save(&current)?;
        Ok(current.clone())
    }

    pub fn sso_profile(&self, id: &str) -> AppResult<SsoProfile> {
        self.current
            .read()
            .sso_profiles
            .iter()
            .find(|p| p.id == id)
            .cloned()
            .ok_or_else(|| AppError::msg(crate::trf!("sso: perfil {id} não existe", "sso: the profile {id} doesn't exist")))
    }
}
