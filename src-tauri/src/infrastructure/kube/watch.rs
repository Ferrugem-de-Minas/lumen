//! Watch em tempo real, reenviado em lotes (para listas grandes não travarem a interface).

use super::resources;
use super::rows::to_row;
use crate::application::ports::EventSink;
use crate::domain::resource::ResourceRef;
use crate::domain::stream::WatchMsg;
use futures::StreamExt;
use kube::runtime::watcher::{self, Event};
use kube::runtime::WatchStreamExt;
use kube::Client;
use serde_json::Value;
use std::time::Duration;

const CHUNK: usize = 250;

/// Só termina quando a task é abortada ou o stream acaba.
pub async fn run(client: Client, id: &str, r: &ResourceRef, ns: Option<&str>, events: &dyn EventSink) {
    let api = resources::api(client, r, ns);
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
                        init.push(to_row(o, r));
                        if init.len() >= CHUNK {
                            let items = std::mem::take(&mut init);
                            events.watch(WatchMsg::ResetChunk { id: id.to_string(), first, items });
                            first = false;
                        }
                    }
                    Some(Ok(Event::InitDone)) => {
                        upserts.clear();
                        deletes.clear();
                        let items = std::mem::take(&mut init);
                        events.watch(WatchMsg::ResetChunk { id: id.to_string(), first, items });
                        events.watch(WatchMsg::ResetDone { id: id.to_string() });
                        crate::infrastructure::mem::trim_soon();
                    }
                    Some(Ok(Event::Apply(o))) => upserts.push(to_row(o, r)),
                    Some(Ok(Event::Delete(o))) => deletes.push(to_row(o, r)),
                    Some(Err(e)) => {
                        let msg = e.to_string();
                        let code = if msg.contains("401") || msg.to_lowercase().contains("unauthorized") { "unauthorized" }
                            else if msg.contains("403") || msg.to_lowercase().contains("forbidden") { "forbidden" } else { "watch" };
                        events.watch(WatchMsg::Error { id: id.to_string(), message: msg, code: code.into() });
                    }
                }
            }
            _ = tick.tick() => {
                if !upserts.is_empty() || !deletes.is_empty() {
                    events.watch(WatchMsg::Batch {
                        id: id.to_string(),
                        upserts: std::mem::take(&mut upserts),
                        deletes: std::mem::take(&mut deletes),
                    });
                }
            }
        }
    }
}
