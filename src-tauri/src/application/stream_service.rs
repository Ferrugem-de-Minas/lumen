use std::collections::HashMap;
use std::sync::Arc;

use parking_lot::Mutex;
use tokio::task::JoinHandle;

use super::ports::{ClusterApi, EventSink};
use crate::domain::resource::ResourceRef;
use crate::domain::stream::LogOptions;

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

    pub fn start_watch(&self, context: String, api: Arc<dyn ClusterApi>, r: ResourceRef, ns: Option<String>) -> String {
        let id = uuid::Uuid::new_v4().to_string();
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

    pub fn start_logs(&self, api: Arc<dyn ClusterApi>, ns: String, pod: String, opts: LogOptions) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let (lid, events) = (id.clone(), self.events.clone());
        let task = tokio::spawn(async move { api.follow_logs(&lid, &ns, &pod, &opts, &*events).await });
        self.logs.lock().insert(id.clone(), task);
        id
    }

    pub fn stop_logs(&self, id: &str) {
        if let Some(task) = self.logs.lock().remove(id) {
            task.abort();
        }
    }
}
