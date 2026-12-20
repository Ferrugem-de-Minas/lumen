use std::collections::HashMap;
use std::sync::Arc;

use parking_lot::Mutex;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use super::ports::{ClusterApi, EventSink, LocalShell, PodShell, Shell, TerminalIo};
use super::{ClusterService, SettingsService};
use crate::domain::{AppError, AppResult};

/// Mesmo comando que o Lens usa para abrir shell em containers.
fn default_pod_shell() -> Vec<String> {
    vec!["sh".into(), "-c".into(), "clear; (bash || ash || sh)".into()]
}

struct Session {
    stdin: mpsc::UnboundedSender<Vec<u8>>,
    resize: mpsc::UnboundedSender<(u16, u16)>,
    cancel: CancellationToken,
}

/// Terminais abertos: em pods, em nós e no próprio computador.
pub struct TerminalService {
    settings: Arc<SettingsService>,
    clusters: Arc<ClusterService>,
    local: Arc<dyn LocalShell>,
    events: Arc<dyn EventSink>,
    sessions: Arc<Mutex<HashMap<String, Session>>>,
}

impl TerminalService {
    pub fn new(settings: Arc<SettingsService>, clusters: Arc<ClusterService>, local: Arc<dyn LocalShell>, events: Arc<dyn EventSink>) -> Self {
        Self { settings, clusters, local, events, sessions: Default::default() }
    }

    pub async fn open_pod(&self, context: &str, namespace: String, pod: String, container: Option<String>, command: Option<Vec<String>>) -> AppResult<String> {
        let api: Arc<dyn ClusterApi> = self.clusters.api(context).await?;
        Ok(self.start(api.pod_shell(PodShell { namespace, pod, container, command: command.unwrap_or_else(default_pod_shell) })))
    }

    pub async fn open_node(&self, context: &str, node: &str) -> AppResult<String> {
        let api = self.clusters.api(context).await?;
        let image = self.settings.get().node_shell_image;
        Ok(self.start(api.node_shell(node, &image).await?))
    }

    /// Terminal do computador, com o KUBECONFIG apontando só para o cluster escolhido.
    pub async fn open_local(&self, context: Option<&str>, namespace: Option<&str>) -> AppResult<String> {
        let kubeconfig = match context {
            Some(id) => Some(self.clusters.temp_kubeconfig(id).await?.0),
            None => None,
        };
        Ok(self.start(self.local.open(kubeconfig.as_deref(), namespace)?))
    }

    pub fn write(&self, id: &str, data: &str) -> AppResult<()> {
        let sessions = self.sessions.lock();
        let session = sessions.get(id).ok_or_else(|| AppError::msg(crate::i18n::tr("terminal fechado", "terminal closed")))?;
        let _ = session.stdin.send(data.as_bytes().to_vec());
        Ok(())
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) {
        if let Some(s) = self.sessions.lock().get(id) {
            let _ = s.resize.send((cols, rows));
        }
    }

    pub fn close(&self, id: &str) {
        if let Some(s) = self.sessions.lock().remove(id) {
            s.cancel.cancel();
        }
    }

    fn start(&self, shell: Box<dyn Shell>) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let (stdin, input) = mpsc::unbounded_channel();
        let (resize_tx, resize) = mpsc::unbounded_channel();
        let cancel = CancellationToken::new();
        self.sessions.lock().insert(id.clone(), Session { stdin, resize: resize_tx, cancel: cancel.clone() });

        let (tid, events, sessions) = (id.clone(), self.events.clone(), self.sessions.clone());
        tokio::spawn(async move {
            let (out_id, out) = (tid.clone(), events.clone());
            let output = Arc::new(move |bytes: &[u8]| out.terminal_data(&out_id, bytes));
            let result = shell.run(TerminalIo { input, resize, cancel, output }).await;
            sessions.lock().remove(&tid);
            events.terminal_exit(&tid, result.err().map(|e| e.to_string()));
        });
        id
    }
}
