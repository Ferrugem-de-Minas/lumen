//! Logs de todos os pods de um workload numa corrente só. Pods novos entram sozinhos
//! e containers que reiniciam continuam, então um redeploy não interrompe a leitura.

use super::logs::params;
use crate::application::ports::EventSink;
use crate::domain::stream::{LogMsg, LogOptions, LogOrigin, WorkloadRef};
use crate::domain::{AppError, AppResult};
use futures::{AsyncBufReadExt, StreamExt};
use k8s_openapi::api::core::v1::Pod;
use k8s_openapi::apimachinery::pkg::apis::meta::v1::LabelSelector;
use k8s_openapi::jiff::Timestamp;
use kube::api::{Api, DynamicObject, ListParams};
use kube::core::{ApiResource, GroupVersionKind};
use kube::runtime::watcher::{self, Event};
use kube::runtime::WatchStreamExt;
use kube::Client;
use std::collections::HashMap;
use std::time::Duration;
use tokio::sync::{mpsc, watch};
use tokio::task::JoinSet;

/// Acima disso, o servidor da API sente o número de conexões.
const MAX_STREAMS: usize = 100;

struct Line {
    source: usize,
    at: Timestamp,
    text: String,
}

fn millis(t: Timestamp) -> f64 {
    t.as_nanosecond() as f64 / 1e6
}

/// "2024-01-01T00:00:00.5Z texto"
fn split(line: &str) -> Option<(Timestamp, &str)> {
    let (at, text) = line.split_once(' ').unwrap_or((line, ""));
    Some((at.parse().ok()?, text))
}

/// O seletor de labels como a API o recebe na URL.
fn selector_text(s: &LabelSelector) -> String {
    let mut parts: Vec<String> = s.match_labels.iter().flatten().map(|(k, v)| format!("{k}={v}")).collect();
    for e in s.match_expressions.iter().flatten() {
        let values = e.values.clone().unwrap_or_default().join(",");
        parts.push(match e.operator.as_str() {
            "In" => format!("{} in ({values})", e.key),
            "NotIn" => format!("{} notin ({values})", e.key),
            "DoesNotExist" => format!("!{}", e.key),
            _ => e.key.clone(),
        });
    }
    parts.join(",")
}

async fn selector(client: &Client, w: &WorkloadRef) -> AppResult<String> {
    let (group, plural) = match w.kind.as_str() {
        "Deployment" => ("apps", "deployments"),
        "StatefulSet" => ("apps", "statefulsets"),
        "DaemonSet" => ("apps", "daemonsets"),
        "ReplicaSet" => ("apps", "replicasets"),
        "Job" => ("batch", "jobs"),
        k => return Err(AppError::msg(crate::trf!("{k} não tem logs", "{k} has no logs"))),
    };
    let ar = ApiResource::from_gvk_with_plural(&GroupVersionKind::gvk(group, "v1", &w.kind), plural);
    let o = Api::<DynamicObject>::namespaced_with(client.clone(), &w.namespace, &ar).get(&w.name).await?;
    let s: LabelSelector = serde_json::from_value(o.data["spec"]["selector"].clone())?;
    let text = selector_text(&s);
    // Um seletor vazio pegaria todos os pods do namespace.
    if text.is_empty() {
        return Err(AppError::msg(crate::trf!("{} não tem seletor de pods", "{} has no pod selector", w.name)));
    }
    Ok(text)
}

fn containers(p: &Pod, only: Option<&str>) -> Vec<String> {
    let Some(spec) = &p.spec else { return vec![] };
    spec.init_containers.iter().flatten().chain(&spec.containers).map(|c| c.name.clone()).filter(|n| only.is_none_or(|o| o == n)).collect()
}

/// Quantas vezes o container reiniciou e se está rodando.
type State = (i32, bool);

/// `None` enquanto o container não tiver log.
fn started(p: &Pod, container: &str) -> Option<State> {
    let st = p.status.as_ref()?;
    let c = st.init_container_statuses.iter().flatten().chain(st.container_statuses.iter().flatten()).find(|c| c.name == container)?;
    let s = c.state.as_ref()?;
    (s.running.is_some() || s.terminated.is_some()).then_some((c.restart_count, s.running.is_some()))
}

/// Lê um container até o pod sumir, reabrindo quando ele reinicia ou a conexão cai.
async fn read(pods: Api<Pod>, pod: String, container: String, source: usize, opts: LogOptions, mut state: watch::Receiver<Option<State>>, out: mpsc::Sender<Line>) {
    let mut last: Option<Timestamp> = None;
    let mut seen: Option<State> = None;
    loop {
        loop {
            let now = *state.borrow_and_update();
            if now.is_some() && now != seen {
                seen = now;
                break;
            }
            if state.changed().await.is_err() {
                return;
            }
        }
        let mut p = params(&LogOptions { container: Some(container.clone()), follow: true, timestamps: true, previous: false, ..opts.clone() });
        if last.is_some() {
            p.tail_lines = None;
            p.since_seconds = None;
            p.since_time = last;
        }
        if let Ok(reader) = pods.log_stream(&pod, &p).await {
            let mut lines = reader.lines().boxed();
            while let Some(Ok(line)) = lines.next().await {
                let Some((at, text)) = split(&line) else { continue };
                // `since_time` só vai até o segundo: o começo pode repetir o que já veio.
                if last.is_some_and(|l| at <= l) {
                    continue;
                }
                last = Some(at);
                if out.send(Line { source, at, text: text.to_string() }).await.is_err() {
                    return;
                }
            }
        }
        if state.has_changed().is_err() {
            return;
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
        // Ainda rodando: foi a conexão que caiu. Se terminou, só uma mudança traz linhas novas.
        if seen.is_some_and(|(_, running)| running) {
            seen = None;
        }
    }
}

pub async fn follow(client: Client, id: &str, w: &WorkloadRef, opts: &LogOptions, events: &dyn EventSink) {
    if let Err(e) = follow_all(client, id, w, opts, events).await {
        events.logs(LogMsg { id: id.into(), lines: vec![], origin: None, done: true, error: Some(e.to_string()) });
    }
}

async fn follow_all(client: Client, id: &str, w: &WorkloadRef, opts: &LogOptions, events: &dyn EventSink) -> AppResult<()> {
    let labels = selector(&client, w).await?;
    let pods: Api<Pod> = Api::namespaced(client, &w.namespace);
    let mut changes = watcher::watcher(pods.clone(), watcher::Config::default().labels(&labels)).default_backoff().boxed();
    let (tx, mut rx) = mpsc::channel::<Line>(4096);
    // Soltar o JoinSet, quando a aba fecha, para todas as leituras.
    let mut tasks = JoinSet::new();
    // uid do pod -> containers, com o canal que avisa cada leitura.
    let mut live: HashMap<String, HashMap<String, watch::Sender<Option<State>>>> = HashMap::new();
    let mut listed: Vec<String> = vec![];
    let mut sources: Vec<String> = vec![];
    let mut batch: Vec<Line> = vec![];
    let mut news = true;
    let mut error = None;
    let mut tick = tokio::time::interval(Duration::from_millis(150));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            ev = changes.next() => {
                let pod = match ev {
                    None => return Ok(()),
                    Some(Err(e)) => { error = Some(e.to_string()); continue; }
                    Some(Ok(Event::Init)) => { listed.clear(); continue; }
                    Some(Ok(Event::InitDone)) => {
                        // Pods que sumiram enquanto a conexão esteve fora.
                        live.retain(|uid, _| listed.contains(uid));
                        news = true;
                        continue;
                    }
                    Some(Ok(Event::Delete(p))) => {
                        live.remove(p.metadata.uid.as_deref().unwrap_or_default());
                        news = true;
                        continue;
                    }
                    Some(Ok(Event::InitApply(p))) => { listed.push(p.metadata.uid.clone().unwrap_or_default()); p }
                    Some(Ok(Event::Apply(p))) => p,
                };
                let (uid, name) = (pod.metadata.uid.clone().unwrap_or_default(), pod.metadata.name.clone().unwrap_or_default());
                let known = live.entry(uid).or_default();
                for c in containers(&pod, opts.container.as_deref()) {
                    let now = started(&pod, &c);
                    if let Some(tx) = known.get(&c) {
                        tx.send_if_modified(|v| std::mem::replace(v, now) != now);
                        continue;
                    }
                    while tasks.try_join_next().is_some() {}
                    if tasks.len() >= MAX_STREAMS {
                        error = Some(crate::trf!("Mostrando só {MAX_STREAMS} containers ao mesmo tempo", "Showing only {MAX_STREAMS} containers at once"));
                        continue;
                    }
                    let (state, state_rx) = watch::channel(now);
                    sources.push(format!("{name}/{c}"));
                    tasks.spawn(read(pods.clone(), name.clone(), c.clone(), sources.len() - 1, opts.clone(), state_rx, tx.clone()));
                    known.insert(c, state);
                    news = true;
                }
            }
            Some(line) = rx.recv() => {
                batch.push(line);
                if batch.len() >= 2000 {
                    send(events, id, &mut batch, &sources, live.len(), error.take());
                }
            }
            _ = tick.tick() => {
                if news || error.is_some() || !batch.is_empty() {
                    news = false;
                    send(events, id, &mut batch, &sources, live.len(), error.take());
                }
            }
        }
    }
}

fn send(events: &dyn EventSink, id: &str, batch: &mut Vec<Line>, sources: &[String], live: usize, error: Option<String>) {
    batch.sort_by_key(|l| l.at);
    let mut origin = LogOrigin { sources: sources.to_vec(), live, ..Default::default() };
    let mut lines = Vec::with_capacity(batch.len());
    for l in batch.drain(..) {
        origin.from.push(l.source);
        origin.at.push(millis(l.at));
        lines.push(l.text);
    }
    events.logs(LogMsg { id: id.into(), lines, origin: Some(origin), done: false, error });
}

/// O que há agora, em ordem de horário, com o pod no começo de cada linha.
pub async fn fetch_all(client: Client, w: &WorkloadRef, opts: LogOptions) -> AppResult<String> {
    let labels = selector(&client, w).await?;
    let pods: Api<Pod> = Api::namespaced(client, &w.namespace);
    let list = pods.list(&ListParams::default().labels(&labels)).await?;
    let mut wanted = vec![];
    for p in &list.items {
        let name = p.metadata.name.clone().unwrap_or_default();
        for c in containers(p, opts.container.as_deref()) {
            if started(p, &c).is_some() {
                wanted.push((name.clone(), c));
            }
        }
    }
    let read = |(pod, container): (String, String)| {
        let (pods, opts) = (pods.clone(), opts.clone());
        async move {
            let p = params(&LogOptions { container: Some(container.clone()), follow: false, timestamps: true, previous: false, ..opts });
            let text = pods.logs(&pod, &p).await?;
            Ok::<_, AppError>(text.lines().filter_map(|l| split(l).map(|(at, t)| (at, format!("{pod}/{container}"), t.to_string()))).collect::<Vec<_>>())
        }
    };
    let mut all = vec![];
    let mut results = futures::stream::iter(wanted.into_iter().map(read)).buffer_unordered(8);
    while let Some(r) = results.next().await {
        all.extend(r?);
    }
    all.sort_by_key(|(at, ..)| *at);
    let mut out = String::new();
    for (at, from, text) in all {
        if opts.timestamps {
            out.push_str(&format!("{at} "));
        }
        out.push_str(&format!("{from} {text}\n"));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_the_selector_like_kubectl() {
        let s: LabelSelector = serde_json::from_value(serde_json::json!({
            "matchLabels": {"app": "api"},
            "matchExpressions": [{"key": "tier", "operator": "In", "values": ["a", "b"]}, {"key": "old", "operator": "DoesNotExist"}, {"key": "x", "operator": "Exists"}]
        }))
        .unwrap();
        assert_eq!(selector_text(&s), "app=api,tier in (a,b),!old,x");
        assert_eq!(selector_text(&LabelSelector::default()), "");
    }

    #[test]
    fn separates_the_time_from_the_text() {
        let (a, text) = split("2024-01-01T00:00:01Z hello world").unwrap();
        let (b, _) = split("2024-01-01T00:00:01.5Z x").unwrap();
        assert!(a < b && text == "hello world");
        assert!(split("not a time").is_none());
    }
}
