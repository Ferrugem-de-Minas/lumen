use std::sync::Arc;

use serde_json::Value;

use super::ports::{HelmCli, HelmTarget};
use super::{ClusterService, SettingsService};
use crate::domain::AppResult;

/// Releases e charts, pelo binário `helm` (igual ao Lens, que também chama o helm).
/// `id` é sempre o contexto do cluster.
pub struct HelmService {
    settings: Arc<SettingsService>,
    clusters: Arc<ClusterService>,
    cli: Arc<dyn HelmCli>,
}

impl HelmService {
    pub fn new(settings: Arc<SettingsService>, clusters: Arc<ClusterService>, cli: Arc<dyn HelmCli>) -> Self {
        Self { settings, clusters, cli }
    }

    async fn run(&self, id: &str, args: &[&str], stdin: Option<&str>) -> AppResult<String> {
        let binary = self.cli.find(self.settings.get().helm_path.as_deref())?;
        let (kubeconfig, context) = self.clusters.temp_kubeconfig(id).await?;
        self.cli.run(&HelmTarget { binary, kubeconfig, context }, args, stdin).await
    }

    fn json(s: &str) -> AppResult<Value> {
        if s.trim().is_empty() {
            return Ok(Value::Array(vec![]));
        }
        Ok(serde_json::from_str(s)?)
    }

    pub async fn list(&self, id: &str, ns: Option<&str>) -> AppResult<Value> {
        let mut args = vec!["list", "-o", "json", "--max", "0", "-a"];
        match ns {
            Some(n) if !n.is_empty() => args.extend(["-n", n]),
            _ => args.push("-A"),
        }
        Self::json(&self.run(id, &args, None).await?)
    }

    pub async fn status(&self, id: &str, ns: &str, release: &str) -> AppResult<Value> {
        Self::json(&self.run(id, &["status", release, "-n", ns, "-o", "json"], None).await?)
    }

    pub async fn values(&self, id: &str, ns: &str, release: &str, all: bool) -> AppResult<String> {
        let mut a = vec!["get", "values", release, "-n", ns, "-o", "yaml"];
        if all {
            a.push("-a");
        }
        self.run(id, &a, None).await
    }

    pub async fn manifest(&self, id: &str, ns: &str, release: &str, revision: Option<i64>) -> AppResult<String> {
        let revision = revision.map(|r| r.to_string());
        let mut a = vec!["get", "manifest", release, "-n", ns];
        if let Some(r) = &revision {
            a.extend(["--revision", r]);
        }
        self.run(id, &a, None).await
    }

    pub async fn history(&self, id: &str, ns: &str, release: &str) -> AppResult<Value> {
        Self::json(&self.run(id, &["history", release, "-n", ns, "-o", "json", "--max", "50"], None).await?)
    }

    pub async fn rollback(&self, id: &str, ns: &str, release: &str, revision: i64) -> AppResult<String> {
        let r = revision.to_string();
        self.run(id, &["rollback", release, &r, "-n", ns, "--wait", "--timeout", "5m"], None).await
    }

    pub async fn uninstall(&self, id: &str, ns: &str, release: &str) -> AppResult<String> {
        self.run(id, &["uninstall", release, "-n", ns], None).await
    }

    /// Instala ou atualiza (`helm upgrade --install`) com values vindos do editor.
    #[allow(clippy::too_many_arguments)]
    pub async fn upgrade_install(
        &self,
        id: &str,
        ns: &str,
        release: &str,
        chart: &str,
        version: Option<&str>,
        values_yaml: &str,
        create_ns: bool,
    ) -> AppResult<String> {
        let mut a = vec!["upgrade", "--install", release, chart, "-n", ns, "-f", "-", "-o", "json"];
        if let Some(v) = version.filter(|v| !v.is_empty()) {
            a.extend(["--version", v]);
        }
        if create_ns {
            a.push("--create-namespace");
        }
        self.run(id, &a, Some(values_yaml)).await
    }

    pub async fn repos(&self, id: &str) -> AppResult<Value> {
        match self.run(id, &["repo", "list", "-o", "json"], None).await {
            Ok(s) => Self::json(&s),
            Err(e) if e.to_string().contains("no repositories") => Ok(Value::Array(vec![])),
            Err(e) => Err(e),
        }
    }

    pub async fn repo_add(&self, id: &str, name: &str, url: &str) -> AppResult<String> {
        self.run(id, &["repo", "add", name, url], None).await?;
        self.run(id, &["repo", "update", name], None).await
    }

    pub async fn search(&self, id: &str, query: &str) -> AppResult<Value> {
        Self::json(&self.run(id, &["search", "repo", query, "-o", "json"], None).await?)
    }

    pub async fn show_values(&self, id: &str, chart: &str, version: Option<&str>) -> AppResult<String> {
        let mut a = vec!["show", "values", chart];
        if let Some(v) = version.filter(|v| !v.is_empty()) {
            a.extend(["--version", v]);
        }
        self.run(id, &a, None).await
    }
}
