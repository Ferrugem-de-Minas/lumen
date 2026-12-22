use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;
use tokio_util::sync::CancellationToken;

use super::ports::EventSink;
use super::{stream_id, ClusterService, SettingsService};
use crate::domain::files::{FileTarget, Listing, TransferMsg};
use crate::domain::AppResult;

pub enum Direction {
    /// Do container para este caminho do computador.
    Download { local: PathBuf, dir: bool },
    /// Deste caminho do computador para dentro da pasta do container.
    Upload { local: PathBuf },
}

/// Arquivos dos containers: listar e copiar nos dois sentidos.
pub struct TransferService {
    settings: Arc<SettingsService>,
    clusters: Arc<ClusterService>,
    events: Arc<dyn EventSink>,
    running: Arc<Mutex<HashMap<String, CancellationToken>>>,
}

impl TransferService {
    pub fn new(settings: Arc<SettingsService>, clusters: Arc<ClusterService>, events: Arc<dyn EventSink>) -> Self {
        Self { settings, clusters, events, running: Default::default() }
    }

    pub async fn list(&self, context: &str, target: &FileTarget) -> AppResult<Listing> {
        self.clusters.api(context).await?.list_files(target).await
    }

    pub async fn add_helper(&self, context: &str, target: &FileTarget) -> AppResult<String> {
        let image = self.settings.get().debug_image;
        self.clusters.api(context).await?.add_file_helper(target, &image).await
    }

    /// Começa a cópia e devolve o id dela. O andamento e o fim chegam como avisos.
    pub async fn start(&self, window: &str, context: &str, target: FileTarget, direction: Direction) -> AppResult<String> {
        let api = self.clusters.api(context).await?;
        let id = stream_id(window);
        let cancel = CancellationToken::new();
        self.running.lock().insert(id.clone(), cancel.clone());
        let (tid, events, running) = (id.clone(), self.events.clone(), self.running.clone());
        tokio::spawn(async move {
            let bytes = AtomicU64::new(0);
            let progress = |n: u64| bytes.store(n, Ordering::Relaxed);
            let copy = async {
                match &direction {
                    Direction::Download { local, dir } => api.download(&target, local, *dir, &progress).await,
                    Direction::Upload { local } => api.upload(&target, local, &progress).await,
                }
            };
            tokio::pin!(copy);
            let mut tick = tokio::time::interval(Duration::from_millis(300));
            let mut told = 0;
            let end = loop {
                tokio::select! {
                    r = &mut copy => break r.map_err(|e| e.to_string()),
                    _ = cancel.cancelled() => break Err(crate::i18n::tr("cancelado", "canceled").to_string()),
                    _ = tick.tick() => {
                        let now = bytes.load(Ordering::Relaxed);
                        if now != told {
                            told = now;
                            events.transfer(TransferMsg { id: tid.clone(), bytes: now, done: false, error: None });
                        }
                    }
                }
            };
            running.lock().remove(&tid);
            let bytes = *end.as_ref().unwrap_or(&told);
            events.transfer(TransferMsg { id: tid, bytes, done: true, error: end.err() });
        });
        Ok(id)
    }

    pub fn cancel(&self, id: &str) {
        if let Some(c) = self.running.lock().remove(id) {
            c.cancel();
        }
    }
}
