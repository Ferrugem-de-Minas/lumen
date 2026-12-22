//! Prometheus fora do cluster (ou Mimir, Thanos, VictoriaMetrics, Grafana Cloud), por HTTP.

use super::kubeconfig::expand_home;
use crate::application::ports::PrometheusClient;
use crate::domain::metrics_source::{Endpoint, MetricsSource};
use crate::domain::{AppError, AppResult};
use async_trait::async_trait;
use serde_json::Value;
use std::time::Duration;

pub struct HttpPrometheus;

#[async_trait]
impl PrometheusClient for HttpPrometheus {
    async fn get(&self, source: &MetricsSource, path: &str, params: &[(&str, String)]) -> AppResult<Value> {
        let Endpoint::Url(base) = source.endpoint()? else { return Err(AppError::msg("prometheus: not a url")) };
        let mut client = reqwest::Client::builder().timeout(Duration::from_secs(30)).connect_timeout(Duration::from_secs(10));
        if let Some(ca) = source.ca_file.as_deref().filter(|c| !c.trim().is_empty()) {
            let pem = std::fs::read(expand_home(ca.trim())).map_err(|e| AppError::msg(format!("{ca}: {e}")))?;
            for c in reqwest::Certificate::from_pem_bundle(&pem)? {
                client = client.add_root_certificate(c);
            }
        }
        let mut req = client.build()?.get(format!("{base}/{path}")).query(params);
        for (k, v) in &source.headers {
            req = req.header(k, v);
        }
        if let Some(t) = source.token.as_deref().filter(|t| !t.is_empty()) {
            req = req.bearer_auth(t);
        } else if let Some(u) = source.username.as_deref().filter(|u| !u.is_empty()) {
            req = req.basic_auth(u, source.password.as_deref());
        }
        let res = req.send().await.map_err(|e| e.without_url())?;
        let status = res.status();
        let text = res.text().await.map_err(|e| e.without_url())?;
        // Uma consulta recusada também vem em JSON, com o motivo.
        match serde_json::from_str::<Value>(&text) {
            Ok(v) if status.is_success() || v["error"].is_string() => Ok(v),
            _ => {
                let start: String = text.trim().chars().take(200).collect();
                Err(AppError::msg(format!("Prometheus: HTTP {status} {start}")))
            }
        }
    }
}
