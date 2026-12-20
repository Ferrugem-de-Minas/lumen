//! Watches em tempo real. Cada assinatura vira uma task que reenvia os eventos
//! ao frontend em lotes (para listas grandes não travarem a interface).

use crate::resources::{self, ResourceRef};
use futures::StreamExt;
use kube::runtime::watcher::{self, Event};
use kube::runtime::WatchStreamExt;
use kube::Client;
use parking_lot::Mutex;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
type AbortHandle = tauri::async_runtime::JoinHandle<()>;

pub const EVENT: &str = "lumen://watch";
const CHUNK: usize = 250;

#[derive(Serialize, Clone)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum WatchMsg {
    /// Pedaço da lista inicial. O frontend só troca a lista ao receber `ResetDone`.
    ResetChunk { id: String, first: bool, items: Vec<Value> },
    ResetDone { id: String },
    Batch { id: String, upserts: Vec<Value>, deletes: Vec<Value> },
    Error { id: String, message: String, code: String },
}

#[derive(Default)]
pub struct WatchManager {
    tasks: Mutex<HashMap<String, (String, AbortHandle)>>,
}

impl WatchManager {
    pub fn start(&self, app: AppHandle, ctx: String, client: Client, r: ResourceRef, ns: Option<String>) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let wid = id.clone();
        let handle = tauri::async_runtime::spawn(async move {
            let api = resources::api(client, &r, ns.as_deref());
            let mut stream = watcher::watcher(api, watcher::Config::default()).default_backoff().boxed();
            let mut init: Vec<Value> = vec![];
            let mut first = true;
            let mut upserts: Vec<Value> = vec![];
            let mut deletes: Vec<Value> = vec![];
            let mut tick = tokio::time::interval(Duration::from_millis(250));
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                tokio::select! {
                    ev = stream.next() => {
                        match ev {
                            None => break,
                            Some(Ok(Event::Init)) => {
                                init.clear();
                                first = true;
                            }
                            Some(Ok(Event::InitApply(o))) => {
                                init.push(resources::to_row(o, &r));
                                if init.len() >= CHUNK {
                                    let items = std::mem::take(&mut init);
                                    let _ = app.emit(EVENT, WatchMsg::ResetChunk { id: wid.clone(), first, items });
                                    first = false;
                                }
                            }
                            Some(Ok(Event::InitDone)) => {
                                upserts.clear();
                                deletes.clear();
                                let items = std::mem::take(&mut init);
                                let _ = app.emit(EVENT, WatchMsg::ResetChunk { id: wid.clone(), first, items });
                                let _ = app.emit(EVENT, WatchMsg::ResetDone { id: wid.clone() });
                                crate::mem::trim_soon();
                            }
                            Some(Ok(Event::Apply(o))) => upserts.push(resources::to_row(o, &r)),
                            Some(Ok(Event::Delete(o))) => deletes.push(resources::to_row(o, &r)),
                            Some(Err(e)) => {
                                let msg = e.to_string();
                                let code = if msg.contains("401") || msg.to_lowercase().contains("unauthorized") { "unauthorized" }
                                    else if msg.contains("403") || msg.to_lowercase().contains("forbidden") { "forbidden" } else { "watch" };
                                let _ = app.emit(EVENT, WatchMsg::Error { id: wid.clone(), message: msg, code: code.into() });
                            }
                        }
                    }
                    _ = tick.tick() => {
                        if !upserts.is_empty() || !deletes.is_empty() {
                            let _ = app.emit(EVENT, WatchMsg::Batch {
                                id: wid.clone(),
                                upserts: std::mem::take(&mut upserts),
                                deletes: std::mem::take(&mut deletes),
                            });
                        }
                    }
                }
            }
        });
        self.tasks.lock().insert(id.clone(), (ctx, handle));
        id
    }

    pub fn stop(&self, id: &str) {
        if let Some((_, h)) = self.tasks.lock().remove(id) {
            h.abort();
        }
    }

    pub fn stop_context(&self, ctx: &str) {
        self.tasks.lock().retain(|_, (c, h)| {
            if c == ctx {
                h.abort();
                false
            } else {
                true
            }
        });
    }
}
