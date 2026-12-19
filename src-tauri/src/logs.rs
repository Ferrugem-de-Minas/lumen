//! Logs de pods em streaming (follow), enviados em lotes.

use crate::error::AppResult;
use futures::AsyncBufReadExt;
use futures::StreamExt;
use k8s_openapi::api::core::v1::Pod;
use kube::api::{Api, LogParams};
use kube::Client;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
type AbortHandle = tauri::async_runtime::JoinHandle<()>;

pub const EVENT: &str = "lumen://logs";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogOptions {
    pub container: Option<String>,
    pub tail_lines: Option<i64>,
    pub previous: bool,
    pub timestamps: bool,
    pub since_seconds: Option<i64>,
    pub follow: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LogMsg {
    pub id: String,
    pub lines: Vec<String>,
    pub done: bool,
    pub error: Option<String>,
}

fn params(o: &LogOptions) -> LogParams {
    LogParams {
        container: o.container.clone(),
        follow: o.follow,
        tail_lines: o.tail_lines,
        previous: o.previous,
        timestamps: o.timestamps,
        since_seconds: o.since_seconds,
        ..Default::default()
    }
}

#[derive(Default)]
pub struct LogManager {
    tasks: Mutex<HashMap<String, AbortHandle>>,
}

impl LogManager {
    pub fn start(&self, app: AppHandle, client: Client, ns: String, pod: String, opts: LogOptions) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let lid = id.clone();
        let h = tauri::async_runtime::spawn(async move {
            let api: Api<Pod> = Api::namespaced(client, &ns);
            let reader = match api.log_stream(&pod, &params(&opts)).await {
                Ok(r) => r,
                Err(e) => {
                    let _ = app.emit(EVENT, LogMsg { id: lid, lines: vec![], done: true, error: Some(crate::error::message_of(&e.into())) });
                    return;
                }
            };
            let mut lines = reader.lines().boxed();
            let mut buf: Vec<String> = vec![];
            let mut tick = tokio::time::interval(Duration::from_millis(120));
            loop {
                tokio::select! {
                    l = lines.next() => match l {
                        Some(Ok(line)) => {
                            buf.push(line);
                            if buf.len() >= 2000 {
                                let _ = app.emit(EVENT, LogMsg { id: lid.clone(), lines: std::mem::take(&mut buf), done: false, error: None });
                            }
                        }
                        Some(Err(e)) => {
                            let _ = app.emit(EVENT, LogMsg { id: lid.clone(), lines: std::mem::take(&mut buf), done: true, error: Some(e.to_string()) });
                            return;
                        }
                        None => break,
                    },
                    _ = tick.tick() => {
                        if !buf.is_empty() {
                            let _ = app.emit(EVENT, LogMsg { id: lid.clone(), lines: std::mem::take(&mut buf), done: false, error: None });
                        }
                    }
                }
            }
            let _ = app.emit(EVENT, LogMsg { id: lid, lines: buf, done: true, error: None });
        });
        self.tasks.lock().insert(id.clone(), h);
        id
    }

    pub fn stop(&self, id: &str) {
        if let Some(h) = self.tasks.lock().remove(id) {
            h.abort();
        }
    }
}

/// Baixa o log inteiro (para salvar em arquivo).
pub async fn fetch_all(client: Client, ns: &str, pod: &str, mut opts: LogOptions) -> AppResult<String> {
    opts.follow = false;
    let api: Api<Pod> = Api::namespaced(client, ns);
    Ok(api.logs(pod, &params(&opts)).await?)
}
