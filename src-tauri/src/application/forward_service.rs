use std::collections::HashMap;
use std::sync::Arc;

use parking_lot::Mutex;
use tokio_util::sync::CancellationToken;

use super::ports::ForwardCounters;
use super::ClusterService;
use crate::domain::forward::{ForwardInfo, ForwardTarget};
use crate::domain::AppResult;

struct Forward {
    info: ForwardInfo,
    counters: Arc<ForwardCounters>,
    cancel: CancellationToken,
}

/// Encaminhamentos de porta abertos.
pub struct ForwardService {
    clusters: Arc<ClusterService>,
    items: Mutex<HashMap<String, Forward>>,
}

impl ForwardService {
    pub fn new(clusters: Arc<ClusterService>) -> Self {
        Self { clusters, items: Default::default() }
    }

    pub fn list(&self) -> Vec<ForwardInfo> {
        self.items
            .lock()
            .values()
            .map(|f| {
                let (connections, last_error) = f.counters.read();
                ForwardInfo { connections, last_error, ..f.info.clone() }
            })
            .collect()
    }

    /// Com `local_port` 0, o sistema escolhe a porta.
    pub async fn start(&self, context: String, target: ForwardTarget, local_port: u16) -> AppResult<ForwardInfo> {
        let api = self.clusters.api(&context).await?;
        let counters = Arc::new(ForwardCounters::default());
        let cancel = CancellationToken::new();
        let local_port = api.port_forward(target.clone(), local_port, counters.clone(), cancel.clone()).await?;
        let scheme = if [443, 8443, 6443].contains(&target.port) { "https" } else { "http" };
        let info = ForwardInfo {
            id: uuid::Uuid::new_v4().to_string(),
            context,
            namespace: target.namespace,
            kind: target.kind,
            name: target.name,
            remote_port: target.port,
            local_port,
            url: format!("{scheme}://localhost:{local_port}"),
            connections: 0,
            last_error: None,
        };
        self.items.lock().insert(info.id.clone(), Forward { info: info.clone(), counters, cancel });
        Ok(info)
    }

    pub fn stop(&self, id: &str) {
        if let Some(f) = self.items.lock().remove(id) {
            f.cancel.cancel();
        }
    }
}
