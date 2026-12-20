//! Carrega o ambiente do shell de login do usuário.
//!
//! Apps de desktop abertos pelo Dock/menu não herdam o PATH do terminal, então
//! plugins exec como `kubelogin`, `aws`, `gke-gcloud-auth-plugin` e `kubectl
//! oidc-login` não seriam encontrados. O Lens resolve isso executando o shell de
//! login e copiando o ambiente (ver `shell-env` em lensapp/lens, licença MIT);
//! esta é a mesma ideia em Rust.

use std::collections::HashMap;
use std::time::Duration;

const MARKER: &str = "__LUMEN_SHELL_ENV__";

#[cfg(unix)]
pub fn resolve_login_shell_env() -> Option<HashMap<String, String>> {
    use std::process::{Command, Stdio};
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into());
    let script = format!("printf '%s' {MARKER}; env -0; exit");
    let mut child = Command::new(&shell)
        .args(["-l", "-i", "-c", &script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env("DISABLE_AUTO_UPDATE", "true") // oh-my-zsh
        .env("ZSH_TMUX_AUTOSTARTED", "true")
        .spawn()
        .ok()?;
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if std::time::Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                tracing::warn!("shell de login demorou demais; usando o ambiente atual");
                return None;
            }
        }
    }
    let out = child.wait_with_output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let idx = text.find(MARKER)?;
    Some(parse_env0(&text[idx + MARKER.len()..]))
}

#[cfg(not(unix))]
pub fn resolve_login_shell_env() -> Option<HashMap<String, String>> {
    None
}

pub fn parse_env0(raw: &str) -> HashMap<String, String> {
    raw.split('\0')
        .filter_map(|kv| {
            let (k, v) = kv.split_once('=')?;
            if k.is_empty() || k.contains(char::is_whitespace) {
                return None;
            }
            Some((k.to_string(), v.to_string()))
        })
        .collect()
}

/// Copia para o processo as variáveis que importam para plugins de autenticação.
pub fn apply_login_shell_env() {
    let Some(env) = resolve_login_shell_env() else { return };
    for (k, v) in env {
        let keep = matches!(
            k.as_str(),
            "PATH" | "KUBECONFIG" | "HTTPS_PROXY" | "HTTP_PROXY" | "NO_PROXY" | "https_proxy" | "http_proxy" | "no_proxy"
                | "SSL_CERT_FILE" | "SSL_CERT_DIR"
        ) || k.starts_with("AWS_")
            || k.starts_with("AZURE_")
            || k.starts_with("GOOGLE_")
            || k.starts_with("CLOUDSDK_")
            || k.starts_with("KUBE");
        if keep && std::env::var(&k).ok().as_deref() != Some(v.as_str()) {
            // SAFETY: chamado uma vez no início, antes de criar threads do runtime.
            unsafe { std::env::set_var(&k, &v) };
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn parses_env0() {
        let m = super::parse_env0("PATH=/a:/b\0FOO=x=y\0bad line\0\0");
        assert_eq!(m["PATH"], "/a:/b");
        assert_eq!(m["FOO"], "x=y");
        assert_eq!(m.len(), 2);
    }
}
