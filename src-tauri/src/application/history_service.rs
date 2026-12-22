use std::sync::Arc;

use super::ports::PrometheusClient;
use super::{now_secs, ClusterService, SettingsService};
use crate::domain::metrics_source::{merge, queries, step, Endpoint, HistoryTarget, MetricsSource, Series};
use crate::domain::{AppError, AppResult};

/// Histórico de CPU e memória, do Prometheus ligado ao cluster.
pub struct HistoryService {
    settings: Arc<SettingsService>,
    clusters: Arc<ClusterService>,
    client: Arc<dyn PrometheusClient>,
}

impl HistoryService {
    pub fn new(settings: Arc<SettingsService>, clusters: Arc<ClusterService>, client: Arc<dyn PrometheusClient>) -> Self {
        Self { settings, clusters, client }
    }

    pub async fn range(&self, context: &str, target: &HistoryTarget, range_secs: i64) -> AppResult<Vec<Series>> {
        let source = self.settings.get().context_metrics.get(context).cloned();
        let source = source.ok_or_else(|| AppError::new("no_metrics_source", crate::i18n::tr("Este cluster não tem um Prometheus configurado", "This cluster has no Prometheus set up")))?;
        self.ask(context, &source, target, range_secs).await
    }

    /// Confere um endereço antes de salvar. Devolve quantas linhas vieram para o cluster.
    pub async fn check(&self, context: &str, source: &MetricsSource) -> AppResult<usize> {
        Ok(self.ask(context, source, &HistoryTarget::Cluster, 3600).await?.len())
    }

    async fn ask(&self, context: &str, source: &MetricsSource, target: &HistoryTarget, range_secs: i64) -> AppResult<Vec<Series>> {
        let step = step(range_secs);
        let (cpu, memory) = queries(source, target, step)?;
        // Em múltiplos do passo, para os pontos não mudarem de lugar a cada atualização.
        let end = now_secs() / step * step;
        let ask = |query: String| async move {
            let params = [("query", query), ("start", (end - range_secs).to_string()), ("end", end.to_string()), ("step", step.to_string())];
            match source.endpoint()? {
                Endpoint::Url(_) => self.client.get(source, "api/v1/query_range", &params).await,
                Endpoint::Service(s) => self.clusters.api(context).await?.service_get(s, "api/v1/query_range", &params).await,
            }
        };
        let (cpu, memory) = futures::try_join!(ask(cpu), ask(memory))?;
        merge(&cpu, &memory)
    }
}
