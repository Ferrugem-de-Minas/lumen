//! Helm via o binário `helm` (igual ao Lens, que também chama o helm).

use crate::error::{AppError, AppResult};
use serde_json::Value;
use std::path::{Path, PathBuf};
use tokio::process::Command;

pub fn helm_binary(custom: Option<&str>) -> AppResult<PathBuf> {
    if let Some(p) = custom.filter(|p| !p.trim().is_empty()) {
        return Ok(PathBuf::from(p));
    }
    which::which("helm").map_err(|_| {
        AppError::msg(crate::i18n::tr("O binário 'helm' não foi encontrado no PATH. Instale o Helm 3 ou defina o caminho nas Configurações.", "The 'helm' binary was not found in the PATH. Install Helm 3 or set its path in Settings."))
    })
}

pub struct Helm {
    pub bin: PathBuf,
    pub kubeconfig: PathBuf,
    pub context: String,
}

impl Helm {
    async fn run(&self, args: &[&str], stdin: Option<&str>) -> AppResult<String> {
        let mut cmd = Command::new(&self.bin);
        cmd.args(args)
            .arg("--kubeconfig")
            .arg(&self.kubeconfig)
            .arg("--kube-context")
            .arg(&self.context)
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        if stdin.is_some() {
            cmd.stdin(std::process::Stdio::piped());
        }
        let mut child = cmd.spawn().map_err(|e| AppError::msg(format!("helm: {e}")))?;
        if let (Some(data), Some(mut si)) = (stdin, child.stdin.take()) {
            use tokio::io::AsyncWriteExt;
            si.write_all(data.as_bytes()).await?;
            drop(si);
        }
        let out = tokio::time::timeout(std::time::Duration::from_secs(600), child.wait_with_output())
            .await
            .map_err(|_| AppError::msg(crate::i18n::tr("helm demorou mais de 10 minutos", "helm took more than 10 minutes")))??;
        if !out.status.success() {
            return Err(AppError::msg(String::from_utf8_lossy(&out.stderr).trim().to_string()));
        }
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    }

    fn json(s: &str) -> AppResult<Value> {
        if s.trim().is_empty() {
            return Ok(Value::Array(vec![]));
        }
        Ok(serde_json::from_str(s)?)
    }

    pub async fn list(&self, ns: Option<&str>) -> AppResult<Value> {
        let mut args = vec!["list", "-o", "json", "--max", "0", "-a"];
        match ns {
            Some(n) if !n.is_empty() => args.extend(["-n", n]),
            _ => args.push("-A"),
        }
        Self::json(&self.run(&args, None).await?)
    }

    pub async fn status(&self, ns: &str, release: &str) -> AppResult<Value> {
        Self::json(&self.run(&["status", release, "-n", ns, "-o", "json"], None).await?)
    }

    pub async fn values(&self, ns: &str, release: &str, all: bool) -> AppResult<String> {
        let mut a = vec!["get", "values", release, "-n", ns, "-o", "yaml"];
        if all {
            a.push("-a");
        }
        self.run(&a, None).await
    }

    pub async fn manifest(&self, ns: &str, release: &str, revision: Option<i64>) -> AppResult<String> {
        let revision = revision.map(|r| r.to_string());
        let mut a = vec!["get", "manifest", release, "-n", ns];
        if let Some(r) = &revision {
            a.extend(["--revision", r]);
        }
        self.run(&a, None).await
    }

    pub async fn history(&self, ns: &str, release: &str) -> AppResult<Value> {
        Self::json(&self.run(&["history", release, "-n", ns, "-o", "json", "--max", "50"], None).await?)
    }

    pub async fn rollback(&self, ns: &str, release: &str, revision: i64) -> AppResult<String> {
        let r = revision.to_string();
        self.run(&["rollback", release, &r, "-n", ns, "--wait", "--timeout", "5m"], None).await
    }

    pub async fn uninstall(&self, ns: &str, release: &str) -> AppResult<String> {
        self.run(&["uninstall", release, "-n", ns], None).await
    }

    /// Instala ou atualiza (`helm upgrade --install`) com values vindos do editor.
    pub async fn upgrade_install(
        &self,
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
        self.run(&a, Some(values_yaml)).await
    }

    pub async fn repos(&self) -> AppResult<Value> {
        match self.run(&["repo", "list", "-o", "json"], None).await {
            Ok(s) => Self::json(&s),
            Err(e) if e.to_string().contains("no repositories") => Ok(Value::Array(vec![])),
            Err(e) => Err(e),
        }
    }

    pub async fn repo_add(&self, name: &str, url: &str) -> AppResult<String> {
        self.run(&["repo", "add", name, url], None).await?;
        self.run(&["repo", "update", name], None).await
    }

    pub async fn search(&self, query: &str) -> AppResult<Value> {
        Self::json(&self.run(&["search", "repo", query, "-o", "json"], None).await?)
    }

    pub async fn show_values(&self, chart: &str, version: Option<&str>) -> AppResult<String> {
        let mut a = vec!["show", "values", chart];
        if let Some(v) = version.filter(|v| !v.is_empty()) {
            a.extend(["--version", v]);
        }
        self.run(&a, None).await
    }
}

#[allow(dead_code)]
pub fn exists(p: &Path) -> bool {
    p.exists()
}
