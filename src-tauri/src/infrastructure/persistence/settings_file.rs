use std::path::{Path, PathBuf};

use super::write_private;
use crate::application::ports::SettingsStore;
use crate::domain::settings::Settings;
use crate::domain::AppResult;

/// `settings.json`.
pub struct SettingsFile {
    path: PathBuf,
}

impl SettingsFile {
    pub fn new(dir: &Path) -> Self {
        Self { path: dir.join("settings.json") }
    }
}

impl SettingsStore for SettingsFile {
    fn load(&self) -> Settings {
        std::fs::read_to_string(&self.path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
    }

    fn save(&self, settings: &Settings) -> AppResult<()> {
        // 0600: o arquivo pode ter client_secret de clientes confidential.
        Ok(write_private(&self.path, serde_json::to_string_pretty(settings)?.as_bytes())?)
    }
}
