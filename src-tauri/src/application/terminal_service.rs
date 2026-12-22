use std::sync::Arc;

use super::ports::{ClusterApi, LocalShell, PodShell};
use super::{ClusterService, SettingsService, TerminalSessions};
use crate::domain::AppResult;

/// Mesmo comando que o Lens usa para abrir shell em containers.
fn default_pod_shell() -> Vec<String> {
    vec!["sh".into(), "-c".into(), "clear; (bash || ash || sh)".into()]
}

/// Terminais abertos: em pods, em nós e no próprio computador.
pub struct TerminalService {
    settings: Arc<SettingsService>,
    clusters: Arc<ClusterService>,
    local: Arc<dyn LocalShell>,
    sessions: Arc<TerminalSessions>,
}

impl TerminalService {
    pub fn new(settings: Arc<SettingsService>, clusters: Arc<ClusterService>, local: Arc<dyn LocalShell>, sessions: Arc<TerminalSessions>) -> Self {
        Self { settings, clusters, local, sessions }
    }

    pub async fn open_pod(&self, window: &str, context: &str, namespace: String, pod: String, container: Option<String>, command: Option<Vec<String>>) -> AppResult<String> {
        let api: Arc<dyn ClusterApi> = self.clusters.api(context).await?;
        Ok(self.sessions.start(window, api.pod_shell(PodShell { namespace, pod, container, command: command.unwrap_or_else(default_pod_shell) }), None).0)
    }

    pub async fn open_node(&self, window: &str, context: &str, node: &str) -> AppResult<String> {
        let api = self.clusters.api(context).await?;
        let image = self.settings.get().node_shell_image;
        Ok(self.sessions.start(window, api.node_shell(node, &image).await?, None).0)
    }

    /// Terminal do computador, com o KUBECONFIG apontando só para o cluster escolhido.
    pub async fn open_local(&self, window: &str, context: Option<&str>, namespace: Option<&str>) -> AppResult<String> {
        let kubeconfig = match context {
            Some(id) => Some(self.clusters.temp_kubeconfig(id).await?.0),
            None => None,
        };
        Ok(self.sessions.start(window, self.local.open(kubeconfig.as_deref(), namespace)?, None).0)
    }
}
