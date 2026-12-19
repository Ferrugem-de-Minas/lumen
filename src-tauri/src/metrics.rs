//! Métricas via metrics-server (metrics.k8s.io) e resumo do cluster.
//! Os conversores de quantidade seguem a lógica de `cpuUnitsToNumber` e
//! `unitsToBytes` do Lens (MIT).

use crate::error::AppResult;
use k8s_openapi::api::core::v1::{Node, Pod};
use kube::api::{Api, DynamicObject, ListParams};
use kube::core::{ApiResource, GroupVersionKind};
use kube::Client;
use serde::Serialize;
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
    let pods = Api::<Pod>::all(client.clone()).list(&ListParams::default()).await?;
    ov.pods = pods.items.len();
    for p in &pods.items {
        let phase = p.status.as_ref().and_then(|s| s.phase.clone()).unwrap_or_else(|| "Unknown".into());
        let running = phase == "Running" || phase == "Pending";
        *ov.pod_phases.entry(phase).or_default() += 1;
        if !running {
            continue;
        }
        for c in p.spec.as_ref().map(|s| s.containers.clone()).unwrap_or_default() {
            if let Some(r) = c.resources {
                if let Some(req) = r.requests {
                    ov.requests.cpu += req.get("cpu").map(|q| cpu_cores(&q.0)).unwrap_or(0.0);
                    ov.requests.memory += req.get("memory").map(|q| bytes(&q.0)).unwrap_or(0.0);
                }
                if let Some(lim) = r.limits {
                    ov.limits.cpu += lim.get("cpu").map(|q| cpu_cores(&q.0)).unwrap_or(0.0);
                    ov.limits.memory += lim.get("memory").map(|q| bytes(&q.0)).unwrap_or(0.0);
                }
            }
        }
    }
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
}
