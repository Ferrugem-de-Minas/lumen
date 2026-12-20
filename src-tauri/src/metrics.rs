//! Métricas via metrics-server (metrics.k8s.io) e resumo do cluster.
//! Os conversores de quantidade seguem a lógica de `cpuUnitsToNumber` e
//! `unitsToBytes` do Lens (MIT).

use crate::error::AppResult;
use k8s_openapi::api::core::v1::Node;
use kube::api::{Api, DynamicObject, ListParams};
use kube::core::{ApiResource, GroupVersionKind, Request};
use kube::Client;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// "250m" -> 0.25, "2" -> 2.0, "1500000n" -> 0.0015 (núcleos)
pub fn cpu_cores(q: &str) -> f64 {
    let q = q.trim();
    let (num, mult) = if let Some(n) = q.strip_suffix('n') {
        (n, 1e-9)
    } else if let Some(n) = q.strip_suffix('u') {
        (n, 1e-6)
    } else if let Some(n) = q.strip_suffix('m') {
        (n, 1e-3)
    } else {
        (q, 1.0)
    };
    num.parse::<f64>().map(|v| v * mult).unwrap_or(0.0)
}

/// "128Mi" -> bytes, "1G" -> 1e9, "1e3" -> 1000
pub fn bytes(q: &str) -> f64 {
    let q = q.trim();
    const BIN: [(&str, f64); 6] = [("Ki", 1024.0), ("Mi", 1048576.0), ("Gi", 1073741824.0), ("Ti", 1099511627776.0), ("Pi", 1125899906842624.0), ("Ei", 1152921504606846976.0)];
    const DEC: [(&str, f64); 7] = [("k", 1e3), ("K", 1e3), ("M", 1e6), ("G", 1e9), ("T", 1e12), ("P", 1e15), ("E", 1e18)];
    for (s, m) in BIN {
        if let Some(n) = q.strip_suffix(s) {
            return n.parse::<f64>().map(|v| v * m).unwrap_or(0.0);
        }
    }
    for (s, m) in DEC {
        if let Some(n) = q.strip_suffix(s) {
            return n.parse::<f64>().map(|v| v * m).unwrap_or(0.0);
        }
    }
    if let Some(n) = q.strip_suffix('m') {
        return n.parse::<f64>().map(|v| v / 1000.0).unwrap_or(0.0);
    }
    q.parse::<f64>().unwrap_or(0.0)
}

#[derive(Debug, Serialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub cpu: f64,
    pub memory: f64,
}

fn metrics_api(client: Client, kind: &str, plural: &str, ns: Option<&str>) -> Api<DynamicObject> {
    let ar = ApiResource::from_gvk_with_plural(&GroupVersionKind::gvk("metrics.k8s.io", "v1beta1", kind), plural);
    match ns {
        Some(n) if !n.is_empty() => Api::namespaced_with(client, n, &ar),
        _ => Api::all_with(client, &ar),
    }
}

pub async fn node_usage(client: Client) -> AppResult<BTreeMap<String, Usage>> {
    let list = metrics_api(client, "NodeMetrics", "nodes", None).list(&ListParams::default()).await?;
    Ok(list
        .items
        .into_iter()
        .map(|o| {
            let u = &o.data["usage"];
            (
                o.metadata.name.unwrap_or_default(),
                Usage { cpu: cpu_cores(u["cpu"].as_str().unwrap_or("0")), memory: bytes(u["memory"].as_str().unwrap_or("0")) },
            )
        })
        .collect())
}

/// Chave "namespace/pod" -> uso somado dos containers.
pub async fn pod_usage(client: Client, ns: Option<&str>) -> AppResult<BTreeMap<String, Usage>> {
    let list = metrics_api(client, "PodMetrics", "pods", ns).list(&ListParams::default()).await?;
    Ok(list
        .items
        .into_iter()
        .map(|o| {
            let mut u = Usage::default();
            for c in o.data["containers"].as_array().cloned().unwrap_or_default() {
                u.cpu += cpu_cores(c["usage"]["cpu"].as_str().unwrap_or("0"));
                u.memory += bytes(c["usage"]["memory"].as_str().unwrap_or("0"));
            }
            (format!("{}/{}", o.metadata.namespace.unwrap_or_default(), o.metadata.name.unwrap_or_default()), u)
        })
        .collect())
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    pub nodes: usize,
    pub nodes_ready: usize,
    pub capacity: Usage,
    pub allocatable: Usage,
    pub requests: Usage,
    pub limits: Usage,
    pub usage: Option<Usage>,
    pub pods_capacity: f64,
    pub pods: usize,
    pub pod_phases: BTreeMap<String, usize>,
    pub metrics_available: bool,
    pub metrics_error: Option<String>,
}

/// Só o que o resumo usa: o resto do pod é descartado já na leitura do JSON.
#[derive(Deserialize)]
struct PodPage {
    #[serde(default)]
    metadata: PageMeta,
    items: Vec<PodLite>,
}

#[derive(Deserialize, Default)]
struct PageMeta {
    #[serde(rename = "continue")]
    continue_: Option<String>,
}

#[derive(Deserialize)]
struct PodLite {
    #[serde(default)]
    spec: PodSpecLite,
    #[serde(default)]
    status: PodStatusLite,
}

#[derive(Deserialize, Default)]
struct PodSpecLite {
    #[serde(default)]
    containers: Vec<ContainerLite>,
}

#[derive(Deserialize, Default)]
struct PodStatusLite {
    phase: Option<String>,
}

#[derive(Deserialize)]
struct ContainerLite {
    #[serde(default)]
    resources: ResourcesLite,
}

#[derive(Deserialize, Default)]
struct ResourcesLite {
    requests: Option<QuantityLite>,
    limits: Option<QuantityLite>,
}

#[derive(Deserialize)]
struct QuantityLite {
    cpu: Option<String>,
    memory: Option<String>,
}

impl Usage {
    fn add(&mut self, q: &QuantityLite) {
        self.cpu += q.cpu.as_deref().map(cpu_cores).unwrap_or(0.0);
        self.memory += q.memory.as_deref().map(bytes).unwrap_or(0.0);
    }
}

impl Overview {
    fn add_pod(&mut self, p: &PodLite) {
        self.pods += 1;
        let phase = p.status.phase.as_deref().unwrap_or("Unknown");
        *self.pod_phases.entry(phase.to_string()).or_default() += 1;
        if phase != "Running" && phase != "Pending" {
            return;
        }
        for c in &p.spec.containers {
            if let Some(q) = &c.resources.requests {
                self.requests.add(q);
            }
            if let Some(q) = &c.resources.limits {
                self.limits.add(q);
            }
        }
    }
}

pub async fn overview(client: Client) -> AppResult<Overview> {
    let nodes = Api::<Node>::all(client.clone()).list(&ListParams::default()).await?;
    let mut ov = Overview { nodes: nodes.items.len(), ..Default::default() };
    for n in &nodes.items {
        if let Some(st) = &n.status {
            if st.conditions.as_ref().map(|c| c.iter().any(|c| c.type_ == "Ready" && c.status == "True")).unwrap_or(false) {
                ov.nodes_ready += 1;
            }
            if let Some(c) = &st.capacity {
                ov.capacity.cpu += c.get("cpu").map(|q| cpu_cores(&q.0)).unwrap_or(0.0);
                ov.capacity.memory += c.get("memory").map(|q| bytes(&q.0)).unwrap_or(0.0);
                ov.pods_capacity += c.get("pods").map(|q| bytes(&q.0)).unwrap_or(0.0);
            }
            if let Some(a) = &st.allocatable {
                ov.allocatable.cpu += a.get("cpu").map(|q| cpu_cores(&q.0)).unwrap_or(0.0);
                ov.allocatable.memory += a.get("memory").map(|q| bytes(&q.0)).unwrap_or(0.0);
            }
        }
    }
    drop(nodes);
    let mut lp = ListParams::default().limit(500);
    loop {
        let req = Request::new("/api/v1/pods").list(&lp).map_err(kube::Error::BuildRequest)?;
        let page: PodPage = client.request(req).await?;
        page.items.iter().for_each(|p| ov.add_pod(p));
        match page.metadata.continue_.filter(|t| !t.is_empty()) {
            Some(t) => lp = lp.continue_token(&t),
            None => break,
        }
    }
    crate::mem::trim_soon();
    match node_usage(client).await {
        Ok(m) => {
            ov.metrics_available = true;
            ov.usage = Some(m.values().fold(Usage::default(), |a, u| Usage { cpu: a.cpu + u.cpu, memory: a.memory + u.memory }));
        }
        Err(e) => ov.metrics_error = Some(crate::error::message_of(&e)),
    }
    Ok(ov)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cpu() {
        assert_eq!(cpu_cores("250m"), 0.25);
        assert_eq!(cpu_cores("2"), 2.0);
        assert!((cpu_cores("1500000n") - 0.0015).abs() < 1e-12);
    }
    #[test]
    fn mem() {
        assert_eq!(bytes("128Mi"), 134217728.0);
        assert_eq!(bytes("1G"), 1e9);
        assert_eq!(bytes("1e3"), 1000.0);
        assert_eq!(bytes("110"), 110.0);
    }

    /// API falsa: duas páginas de pods e sem metrics-server.
    #[tokio::test]
    async fn overview_soma_todas_as_paginas() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", l.local_addr().unwrap());
        tokio::spawn(async move {
            loop {
                let (mut s, _) = l.accept().await.unwrap();
                let mut req = Vec::new();
                let mut b = [0u8; 4096];
                while !req.windows(4).any(|w| w == b"\r\n\r\n") {
                    let n = s.read(&mut b).await.unwrap();
                    if n == 0 {
                        break;
                    }
                    req.extend_from_slice(&b[..n]);
                }
                let req = String::from_utf8_lossy(&req).to_string();
                let path = req.split(' ').nth(1).unwrap_or("").to_string();
                let (code, body) = if path.starts_with("/api/v1/nodes") {
                    (200, r#"{"apiVersion":"v1","kind":"NodeList","metadata":{},"items":[]}"#)
                } else if path.starts_with("/api/v1/pods") && path.contains("continue=p2") {
                    (200, r#"{"metadata":{},"items":[{"metadata":{},"spec":{"containers":[{"name":"b","resources":{"requests":{"cpu":"1"}}}]},"status":{"phase":"Succeeded"}},{"metadata":{},"spec":{"containers":[{"name":"c"}]},"status":{"phase":"Pending"}}]}"#)
                } else if path.starts_with("/api/v1/pods") && path.contains("limit=500") {
                    (200, r#"{"metadata":{"continue":"p2"},"items":[{"metadata":{},"spec":{"containers":[{"name":"a","resources":{"requests":{"cpu":"250m","memory":"1Mi"},"limits":{"cpu":"1"}}}]},"status":{"phase":"Running"}}]}"#)
                } else {
                    (404, r#"{"kind":"Status","apiVersion":"v1","metadata":{},"status":"Failure","message":"sem métricas","reason":"NotFound","code":404}"#)
                };
                let out = format!("HTTP/1.1 {code} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                let _ = s.write_all(out.as_bytes()).await;
            }
        });
        let client = Client::try_from(kube::Config::new(url.parse().unwrap())).unwrap();
        let ov = overview(client).await.unwrap();
        assert_eq!(ov.pods, 3);
        assert_eq!(ov.pod_phases.get("Succeeded"), Some(&1));
        assert_eq!((ov.requests.cpu, ov.requests.memory, ov.limits.cpu), (0.25, 1048576.0, 1.0));
        assert!(!ov.metrics_available);
    }
}
