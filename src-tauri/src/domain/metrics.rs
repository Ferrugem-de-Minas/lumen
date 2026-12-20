//! Quantidades do Kubernetes e resumo do cluster. Os conversores seguem a lógica de
//! `cpuUnitsToNumber` e `unitsToBytes` do Lens (MIT).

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
