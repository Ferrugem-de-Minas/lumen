use std::collections::HashMap;
use std::sync::Arc;

use parking_lot::Mutex;
use tokio::task::JoinHandle;

use super::ports::{ClusterApi, EventSink};
use super::stream_id;
use crate::domain::resource::ResourceRef;
use crate::domain::stream::{LogOptions, WorkloadRef};

/// Watches e logs abertos. Cada um é uma task, parada quando a tela não precisa mais dela.
pub struct StreamService {
    events: Arc<dyn EventSink>,
    /// id → (contexto, task)
    watches: Mutex<HashMap<String, (String, JoinHandle<()>)>>,
    logs: Mutex<HashMap<String, JoinHandle<()>>>,
}

impl StreamService {
    pub fn new(events: Arc<dyn EventSink>) -> Self {
        Self { events, watches: Default::default(), logs: Default::default() }
    }

    pub fn start_watch(&self, window: &str, context: String, api: Arc<dyn ClusterApi>, r: ResourceRef, ns: Option<String>) -> String {
        let id = stream_id(window);
        let (wid, events) = (id.clone(), self.events.clone());
        let task = tokio::spawn(async move { api.watch(&wid, &r, ns.as_deref(), &*events).await });
        self.watches.lock().insert(id.clone(), (context, task));
        id
    }

    pub fn stop_watch(&self, id: &str) {
        if let Some((_, task)) = self.watches.lock().remove(id) {
            task.abort();
        }
    }

    pub fn stop_context(&self, context: &str) {
        self.watches.lock().retain(|_, (c, task)| {
            if c == context {
                task.abort();
            }
            c != context
        });
    }

    pub fn start_logs(&self, window: &str, api: Arc<dyn ClusterApi>, ns: String, pod: String, opts: LogOptions) -> String {
        let id = stream_id(window);
        let (lid, events) = (id.clone(), self.events.clone());
        let task = tokio::spawn(async move { api.follow_logs(&lid, &ns, &pod, &opts, &*events).await });
        self.logs.lock().insert(id.clone(), task);
        id
    }

    pub fn start_workload_logs(&self, window: &str, api: Arc<dyn ClusterApi>, workload: WorkloadRef, opts: LogOptions) -> String {
        let id = stream_id(window);
        let (lid, events) = (id.clone(), self.events.clone());
        let task = tokio::spawn(async move { api.follow_workload_logs(&lid, &workload, &opts, &*events).await });
        self.logs.lock().insert(id.clone(), task);
        id
    }

    /// Para o que era de uma janela que não existe mais.
    pub fn close_window(&self, window: &str) {
        let prefix = format!("{window}/");
        self.watches.lock().retain(|id, (_, task)| {
            let mine = id.starts_with(&prefix);
            if mine {
                task.abort();
            }
            !mine
        });
        self.logs.lock().retain(|id, task| {
            let mine = id.starts_with(&prefix);
            if mine {
                task.abort();
            }
            !mine
        });
    }

    pub fn stop_logs(&self, id: &str) {
        if let Some(task) = self.logs.lock().remove(id) {
            task.abort();
        }
    }
}
