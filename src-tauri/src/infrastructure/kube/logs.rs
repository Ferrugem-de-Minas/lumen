//! Logs de pods em streaming (follow), enviados em lotes.

use crate::application::ports::EventSink;
use crate::domain::stream::{LogMsg, LogOptions};
use crate::domain::{AppError, AppResult};
use futures::AsyncBufReadExt;
use futures::StreamExt;
use k8s_openapi::api::core::v1::Pod;
use kube::api::{Api, LogParams};
use kube::Client;
use std::time::Duration;

pub(super) fn params(o: &LogOptions) -> LogParams {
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

pub async fn follow(client: Client, id: &str, ns: &str, pod: &str, opts: &LogOptions, events: &dyn EventSink) {
    let api: Api<Pod> = Api::namespaced(client, ns);
    let reader = match api.log_stream(pod, &params(opts)).await {
        Ok(r) => r,
        Err(e) => {
            events.logs(LogMsg { id: id.to_string(), lines: vec![], origin: None, done: true, error: Some(AppError::from(e).to_string()) });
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
                        events.logs(LogMsg { id: id.to_string(), lines: std::mem::take(&mut buf), origin: None, done: false, error: None });
                    }
                }
                Some(Err(e)) => {
                    events.logs(LogMsg { id: id.to_string(), lines: std::mem::take(&mut buf), origin: None, done: true, error: Some(e.to_string()) });
                    return;
                }
                None => break,
            },
            _ = tick.tick() => {
                if !buf.is_empty() {
                    events.logs(LogMsg { id: id.to_string(), lines: std::mem::take(&mut buf), origin: None, done: false, error: None });
                }
            }
        }
    }
    events.logs(LogMsg { id: id.to_string(), lines: buf, origin: None, done: true, error: None });
}

/// Baixa o log inteiro (para salvar em arquivo).
pub async fn fetch_all(client: Client, ns: &str, pod: &str, mut opts: LogOptions) -> AppResult<String> {
    opts.follow = false;
    let api: Api<Pod> = Api::namespaced(client, ns);
    Ok(api.logs(pod, &params(&opts)).await?)
}
