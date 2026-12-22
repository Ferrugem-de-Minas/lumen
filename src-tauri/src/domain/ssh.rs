//! Servidor SSH por onde se chega a um cluster sem endereço público (bastion).

use super::{AppError, AppResult};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SshBastion {
    /// `usuario@servidor`, ou um nome do ~/.ssh/config.
    pub host: String,
    pub port: Option<u16>,
    pub identity_file: Option<String>,
}

impl SshBastion {
    pub fn check(&self) -> AppResult<()> {
        let h = self.host.trim();
        // Um "servidor" que começa com "-" viraria uma opção do ssh, e opções rodam comandos.
        if h.is_empty() || h.starts_with('-') || h.chars().any(|c| c.is_whitespace() || c.is_control()) {
            return Err(AppError::msg(crate::trf!("Servidor SSH inválido: '{h}'. Use usuario@servidor ou um nome do ~/.ssh/config", "Invalid SSH server: '{h}'. Use user@server or a name from ~/.ssh/config")));
        }
        Ok(())
    }

    /// Argumentos do `ssh` que abre um proxy SOCKS em `local_port` e não roda nada no servidor.
    /// Em `batch`, ele falha em vez de perguntar.
    pub fn args(&self, local_port: u16, batch: bool) -> Vec<String> {
        let mut a: Vec<String> = vec!["-N".into(), "-T".into(), "-D".into(), format!("127.0.0.1:{local_port}")];
        let options = [
            "ExitOnForwardFailure=yes",
            "ServerAliveInterval=15",
            "ServerAliveCountMax=3",
            "ConnectTimeout=15",
            // Uma conexão já aberta por outro ssh não pode levar o túnel junto quando fechar.
            "ControlMaster=no",
            "ControlPath=none",
        ];
        for o in options.into_iter().chain(batch.then_some("BatchMode=yes")) {
            a.extend(["-o".into(), o.into()]);
        }
        if let Some(p) = self.port {
            a.extend(["-p".into(), p.to_string()]);
        }
        if let Some(k) = self.identity_file.as_deref().filter(|k| !k.trim().is_empty()) {
            a.extend(["-i".into(), k.trim().into()]);
        }
        a.extend(["--".into(), self.host.trim().into()]);
        a
    }
}

/// O `ssh` em modo silencioso falhou por algo que a pessoa pode responder.
pub fn needs_answer(output: &str) -> bool {
    let o = output.to_lowercase();
    if o.contains("identification has changed") {
        return false;
    }
    ["permission denied", "host key verification failed", "too many authentication failures", "passphrase"].iter().any(|p| o.contains(p))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_option_is_not_a_server() {
        for bad in ["", "  ", "-oProxyCommand=x", "a b", "a\nb"] {
            assert!(SshBastion { host: bad.into(), ..Default::default() }.check().is_err(), "{bad:?}");
        }
        assert!(SshBastion { host: "ops@bastion".into(), ..Default::default() }.check().is_ok());
    }

    #[test]
    fn the_server_comes_last_after_the_options() {
        let b = SshBastion { host: "ops@bastion".into(), port: Some(2222), identity_file: Some("/k".into()) };
        let a = b.args(1080, true);
        assert_eq!(a[a.len() - 6..], ["-p", "2222", "-i", "/k", "--", "ops@bastion"]);
        assert!(a.contains(&"BatchMode=yes".to_string()) && a.contains(&"127.0.0.1:1080".to_string()));
        assert!(!b.args(1080, false).contains(&"BatchMode=yes".to_string()));
    }

    #[test]
    fn a_changed_server_key_is_not_something_to_answer() {
        assert!(needs_answer("ops@b: Permission denied (publickey,password)."));
        assert!(!needs_answer("WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!\nHost key verification failed."));
        assert!(!needs_answer("ssh: connect to host b port 22: Connection refused"));
    }
}
