//! Histórico de CPU e memória vindo de um Prometheus: onde ele fica e o que perguntar.

use super::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MetricsSource {
    /// Endereço (`https://…`, com prefixo se houver) ou um Service do cluster (`namespace/nome:porta`).
    pub url: String,
    pub username: Option<String>,
    pub password: Option<String>,
    pub token: Option<String>,
    /// Cabeçalhos extras, como o `X-Scope-OrgID` do Mimir.
    pub headers: BTreeMap<String, String>,
    /// Labels que escolhem este cluster num servidor com vários: `cluster="prod"`.
    pub filter: String,
    pub ca_file: Option<String>,
}

pub enum Endpoint<'a> {
    Url(&'a str),
    Service(&'a str),
}

impl MetricsSource {
    pub fn endpoint(&self) -> AppResult<Endpoint<'_>> {
        let u = self.url.trim().trim_end_matches('/');
        if u.starts_with("http://") || u.starts_with("https://") {
            return Ok(Endpoint::Url(u));
        }
        let name = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.');
        match u.split_once('/').map(|(ns, rest)| (ns, rest.split(':').collect::<Vec<_>>())) {
            Some((ns, parts)) if name(ns) && matches!(parts.len(), 2 | 3) && parts.iter().all(|p| name(p)) => Ok(Endpoint::Service(u)),
            _ => Err(AppError::msg(crate::i18n::tr("Endereço do Prometheus inválido: use https://… ou namespace/service:porta", "Invalid Prometheus address: use https://… or namespace/service:port"))),
        }
    }

    fn matchers(&self) -> AppResult<String> {
        let f = self.filter.trim().trim_matches(',').trim();
        if f.contains(['{', '}']) {
            return Err(AppError::msg(crate::i18n::tr("O filtro de labels não leva chaves. Exemplo: cluster=\"prod\"", "The label filter has no braces. Example: cluster=\"prod\"")));
        }
        Ok(if f.is_empty() { String::new() } else { format!(",{f}") })
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum HistoryTarget {
    Pod { namespace: String, name: String },
    /// Todos os pods que o workload já teve, um por linha.
    Workload { namespace: String, kind: String, name: String },
    Node { name: String },
    Cluster,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Sample {
    /// Milissegundos desde 1970.
    pub t: i64,
    pub cpu: f64,
    pub memory: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Series {
    pub name: String,
    pub samples: Vec<Sample>,
}

/// Intervalo entre os pontos, em segundos: uns 240 por gráfico.
pub fn step(range_secs: i64) -> i64 {
    (range_secs / 240).max(15)
}

/// As consultas de CPU (núcleos) e de memória (bytes).
pub fn queries(source: &MetricsSource, target: &HistoryTarget, step: i64) -> AppResult<(String, String)> {
    let extra = source.matchers()?;
    let window = (step * 2).max(300);
    let by_pod = |labels: String| {
        // O `max` junta as cópias que réplicas do Prometheus gravam do mesmo container.
        let q = |inner: String| format!("sum by (pod) (max by (namespace, pod, container) ({inner}))");
        (
            q(format!("rate(container_cpu_usage_seconds_total{{{labels},container!=\"\",container!=\"POD\"{extra}}}[{window}s])")),
            q(format!("container_memory_working_set_bytes{{{labels},container!=\"\",container!=\"POD\"{extra}}}")),
        )
    };
    Ok(match target {
        HistoryTarget::Pod { namespace, name } => by_pod(format!("namespace=\"{}\",pod=\"{}\"", valid(namespace)?, valid(name)?)),
        HistoryTarget::Workload { namespace, kind, name } => {
            let name = valid(name)?.replace('.', "[.]");
            let suffix = match kind.as_str() {
                "Deployment" => "-[bcdfghjklmnpqrstvwxz2456789]{6,10}-[a-z0-9]{5}",
                "StatefulSet" => "-[0-9]+",
                _ => "-[a-z0-9]{5}",
            };
            by_pod(format!("namespace=\"{}\",pod=~\"{name}{suffix}\"", valid(namespace)?))
        }
        // Conforme a instalação, o nó está em `node` ou em `instance`.
        HistoryTarget::Node { name } => {
            let n = valid(name)?;
            let of = |metric: &str, rate: bool| {
                let sel = |l: String| {
                    let s = format!("{metric}{{id=\"/\",{l}{extra}}}");
                    if rate { format!("rate({s}[{window}s])") } else { s }
                };
                format!("max({} or {})", sel(format!("node=\"{n}\"")), sel(format!("instance=~\"{}(:[0-9]+)?\"", n.replace('.', "[.]"))))
            };
            (of("container_cpu_usage_seconds_total", true), of("container_memory_working_set_bytes", false))
        }
        HistoryTarget::Cluster => (
            format!("sum(max by (instance) (rate(container_cpu_usage_seconds_total{{id=\"/\"{extra}}}[{window}s])))"),
            format!("sum(max by (instance) (container_memory_working_set_bytes{{id=\"/\"{extra}}}))"),
        ),
    })
}

/// Nomes do Kubernetes não têm aspas nem chaves; o resto não pode entrar na consulta.
fn valid(name: &str) -> AppResult<&str> {
    if !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.' | '_')) {
        Ok(name)
    } else {
        Err(AppError::msg(crate::trf!("nome inválido: {name}", "invalid name: {name}")))
    }
}

/// Junta as respostas de CPU e de memória numa linha por pod.
pub fn merge(cpu: &Value, memory: &Value) -> AppResult<Vec<Series>> {
    let mut out: BTreeMap<String, BTreeMap<i64, (f64, f64)>> = BTreeMap::new();
    for (answer, is_cpu) in [(cpu, true), (memory, false)] {
        if answer["status"] != "success" {
            let why = answer["error"].as_str().unwrap_or(crate::i18n::tr("a resposta não é de um Prometheus", "the answer is not from a Prometheus"));
            return Err(AppError::msg(format!("Prometheus: {why}")));
        }
        for r in answer["data"]["result"].as_array().into_iter().flatten() {
            let line = out.entry(r["metric"]["pod"].as_str().unwrap_or_default().to_string()).or_default();
            for v in r["values"].as_array().into_iter().flatten() {
                let (Some(t), Some(n)) = (v[0].as_f64(), v[1].as_str().and_then(|s| s.parse::<f64>().ok())) else { continue };
                if n.is_finite() {
                    let p = line.entry((t * 1000.0) as i64).or_default();
                    if is_cpu { p.0 = n } else { p.1 = n }
                }
            }
        }
    }
    Ok(out
        .into_iter()
        .map(|(name, points)| Series { name, samples: points.into_iter().map(|(t, (cpu, memory))| Sample { t, cpu, memory }).collect() })
        .filter(|s| !s.samples.is_empty())
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn source(url: &str) -> MetricsSource {
        MetricsSource { url: url.into(), ..Default::default() }
    }

    #[test]
    fn tells_an_address_from_a_service() {
        assert!(matches!(source("https://m.example.com/prometheus/").endpoint(), Ok(Endpoint::Url("https://m.example.com/prometheus"))));
        assert!(matches!(source("monitoring/prometheus-server:80").endpoint(), Ok(Endpoint::Service(_))));
        for bad in ["", "prometheus", "a/b", "a/../b:80", "ftp://x/y:1"] {
            assert!(source(bad).endpoint().is_err(), "{bad}");
        }
    }

    #[test]
    fn queries_carry_the_filter_and_refuse_odd_names() {
        let s = MetricsSource { filter: " cluster=\"prod\", ".into(), ..Default::default() };
        let (cpu, mem) = queries(&s, &HistoryTarget::Workload { namespace: "dev".into(), kind: "Deployment".into(), name: "api".into() }, 15).unwrap();
        assert!(cpu.contains("namespace=\"dev\",pod=~\"api-[bcdf") && cpu.contains(",cluster=\"prod\"}[300s]"), "{cpu}");
        assert!(mem.contains("container_memory_working_set_bytes{namespace"));
        assert!(queries(&s, &HistoryTarget::Pod { namespace: "dev".into(), name: "x\"} or up{a=\"".into() }, 15).is_err());
        assert!(queries(&MetricsSource { filter: "{a=\"b\"}".into(), ..Default::default() }, &HistoryTarget::Cluster, 15).is_err());
    }

    #[test]
    fn joins_cpu_and_memory_by_pod_and_moment() {
        let a = |v: Value| json!({"status": "success", "data": {"result": [{"metric": {"pod": "p"}, "values": v}]}});
        let s = merge(&a(json!([[10, "0.5"], [25, "NaN"]])), &a(json!([[10, "100"], [25, "200"]]))).unwrap();
        assert_eq!(s, [Series { name: "p".into(), samples: vec![Sample { t: 10_000, cpu: 0.5, memory: 100.0 }, Sample { t: 25_000, cpu: 0.0, memory: 200.0 }] }]);
        assert!(merge(&json!({"status": "error", "error": "no org id"}), &json!({})).unwrap_err().message().contains("no org id"));
    }
}
