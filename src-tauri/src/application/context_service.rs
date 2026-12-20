use std::path::PathBuf;
use std::sync::Arc;

use super::ports::KubeconfigStore;
use super::SettingsService;
use crate::domain::context::ContextInfo;
use crate::domain::settings::Settings;
use crate::domain::AppResult;

/// Arquivos de kubeconfig e os contextos que eles trazem.
pub struct ContextService {
    settings: Arc<SettingsService>,
    kubeconfigs: Arc<dyn KubeconfigStore>,
}

impl ContextService {
    pub fn new(settings: Arc<SettingsService>, kubeconfigs: Arc<dyn KubeconfigStore>) -> Self {
        Self { settings, kubeconfigs }
    }

    pub fn list(&self) -> Vec<ContextInfo> {
        self.kubeconfigs.contexts(&self.settings.get())
    }

    pub fn files(&self) -> Vec<PathBuf> {
        self.kubeconfigs.files(&self.settings.get())
    }

    pub fn add_path(&self, path: String) -> AppResult<Settings> {
        self.settings.update(|s| {
            if !s.kubeconfig_paths.contains(&path) {
                s.kubeconfig_paths.push(path)
            }
        })
    }

    pub fn remove_path(&self, path: &str) -> AppResult<Settings> {
        self.settings.update(|s| s.kubeconfig_paths.retain(|p| p != path))
    }

    /// Salva um kubeconfig colado na interface (como "Add from kubeconfig" do Lens).
    pub fn add_text(&self, name: &str, yaml: &str) -> AppResult<Settings> {
        let path = self.kubeconfigs.save_text(name, yaml)?;
        self.add_path(path.display().to_string())
    }
}
