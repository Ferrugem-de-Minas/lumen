//! Roda o plugin de credenciais do kubeconfig (`exec`) num terminal, para ele poder
//! perguntar uma senha ou um código. O kube-rs roda o plugin sem terminal nenhum.

use super::kubeconfig;
use super::persistence::write_private;
use crate::application::ports::{CredentialPlugins, PluginLogin, PluginRun};
use crate::domain::settings::Settings;
use crate::domain::{AppError, AppResult};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub struct ExecPlugins {
    dir: PathBuf,
}

impl ExecPlugins {
    /// `dir` guarda as credenciais, em arquivos 0600.
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }
}

impl CredentialPlugins for ExecPlugins {
    #[cfg(not(unix))]
    fn prepare(&self, _: &Settings, _: &str) -> AppResult<PluginRun> {
        Err(AppError::msg(crate::i18n::tr("O login com perguntas ainda não funciona no Windows", "Logins that ask questions don't work on Windows yet")))
    }

    #[cfg(unix)]
    fn prepare(&self, settings: &Settings, id: &str) -> AppResult<PluginRun> {
        let (kc, info) = kubeconfig::find_context(settings, id)?;
        let exec = info
            .user
            .as_ref()
            .and_then(|u| kc.auth_infos.iter().find(|a| &a.name == u))
            .and_then(|a| a.auth_info.as_ref())
            .and_then(|a| a.exec.clone())
            .ok_or_else(|| AppError::msg(crate::i18n::tr("Este contexto não usa um plugin de login", "This context doesn't use a login plugin")))?;
        let command = exec.command.clone().unwrap_or_default();
        if which::which(&command).is_err() {
            return Err(AppError::new("auth", crate::trf!("O plugin de credenciais '{command}' não foi encontrado", "The credential plugin '{command}' was not found")));
        }

        let mut spec = json!({ "interactive": true });
        if exec.provide_cluster_info {
            if let Some(c) = kc.clusters.iter().find(|c| c.name == info.cluster).and_then(|c| c.cluster.as_ref()) {
                let ca = c.certificate_authority_data.clone().or_else(|| {
                    use base64::Engine;
                    std::fs::read(c.certificate_authority.as_ref()?).ok().map(|b| base64::engine::general_purpose::STANDARD.encode(b))
                });
                spec["cluster"] = json!({ "server": c.server, "certificate-authority-data": ca, "insecure-skip-tls-verify": c.insecure_skip_tls_verify, "tls-server-name": c.tls_server_name });
            }
        }
        let exec_info = json!({ "apiVersion": exec.api_version, "kind": "ExecCredential", "spec": spec });

        std::fs::create_dir_all(&self.dir)?;
        let answer = self.dir.join(format!("{id}-{}.json", uuid::Uuid::new_v4()));
        // A resposta vai para um arquivo e as perguntas ficam no terminal: num PTY, as duas se misturariam.
        let mut cmd = portable_pty::CommandBuilder::new("/bin/sh");
        cmd.args(["-c", "umask 077; out=$LUMEN_ANSWER; unset LUMEN_ANSWER; exec \"$0\" \"$@\" >\"$out\"", &command]);
        cmd.args(exec.args.clone().unwrap_or_default());
        for e in exec.env.iter().flatten() {
            if let (Some(k), Some(v)) = (e.get("name"), e.get("value")) {
                cmd.env(k, v);
            }
        }
        cmd.env("KUBERNETES_EXEC_INFO", exec_info.to_string());
        cmd.env("LUMEN_ANSWER", &answer);
        cmd.env("TERM", "xterm-256color");
        if let Some(home) = dirs::home_dir() {
            cmd.cwd(home);
        }
        let shell = super::pty::spawn(cmd, true)?;
        let (guard, base) = (Answer(answer), self.dir.join(id));
        Ok((Box::new(shell), Box::new(move || save(&std::fs::read_to_string(&guard.0)?, &base))))
    }
}

/// Apaga a resposta do plugin mesmo quando o login é cancelado.
#[cfg(unix)]
struct Answer(PathBuf);

#[cfg(unix)]
impl Drop for Answer {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Lê o ExecCredential e guarda o que veio em `base`.token, .crt e .key.
fn save(text: &str, base: &Path) -> AppResult<PluginLogin> {
    let v: Value = serde_json::from_str(text.trim()).map_err(|_| AppError::new("auth", crate::i18n::tr("O plugin de login não devolveu uma credencial", "The login plugin didn't return a credential")))?;
    let status = &v["status"];
    let put = |field: &str, ext: &str| -> AppResult<Option<PathBuf>> {
        let Some(value) = status[field].as_str().filter(|s| !s.is_empty()) else { return Ok(None) };
        let path = base.with_extension(ext);
        write_private(&path, value.as_bytes())?;
        Ok(Some(path))
    };
    let token_file = put("token", "token")?;
    let certificate = put("clientCertificateData", "crt")?.zip(put("clientKeyData", "key")?);
    if token_file.is_none() && certificate.is_none() {
        return Err(AppError::new("auth", crate::i18n::tr("O plugin de login não devolveu uma credencial", "The login plugin didn't return a credential")));
    }
    let expires_at = status["expirationTimestamp"].as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|t| t.timestamp());
    Ok(PluginLogin { token_file, certificate, expires_at })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_what_the_plugin_returned() {
        let dir = tempfile::tempdir().unwrap();
        let l = save(r#"{"kind":"ExecCredential","status":{"token":"abc","expirationTimestamp":"2030-01-01T00:00:00Z"}}"#, &dir.path().join("c1")).unwrap();
        assert_eq!(std::fs::read_to_string(l.token_file.unwrap()).unwrap(), "abc");
        assert_eq!(l.expires_at, Some(1893456000));
        assert!(l.certificate.is_none());
        assert_eq!(save("Enter MFA code:", &dir.path().join("c1")).unwrap_err().code(), "auth");
        assert!(save(r#"{"status":{}}"#, &dir.path().join("c1")).is_err());
    }
}
