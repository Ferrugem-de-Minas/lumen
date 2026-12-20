//! O binário `helm` do computador.

use crate::application::ports::{HelmCli, HelmTarget};
use crate::domain::{AppError, AppResult};
use async_trait::async_trait;
use std::path::PathBuf;
use tokio::process::Command;

pub struct SystemHelm;

#[async_trait]
impl HelmCli for SystemHelm {
    fn find(&self, custom: Option<&str>) -> AppResult<PathBuf> {
        if let Some(p) = custom.filter(|p| !p.trim().is_empty()) {
            return Ok(PathBuf::from(p));
        }
        which::which("helm").map_err(|_| {
            AppError::msg(crate::i18n::tr("O binário 'helm' não foi encontrado no PATH. Instale o Helm 3 ou defina o caminho nas Configurações.", "The 'helm' binary was not found in the PATH. Install Helm 3 or set its path in Settings."))
        })
    }

    async fn run(&self, target: &HelmTarget, args: &[&str], stdin: Option<&str>) -> AppResult<String> {
        let mut cmd = Command::new(&target.binary);
        cmd.args(args)
            .arg("--kubeconfig")
            .arg(&target.kubeconfig)
            .arg("--kube-context")
            .arg(&target.context)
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
}
