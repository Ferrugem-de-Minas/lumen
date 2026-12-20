//! Estado da conexão com um cluster e a pausa depois de falhas de login.

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClusterStatus {
    pub id: String,
    /// connected | auth_failed | sso_login_required | offline | blocked
    pub status: String,
    pub version: Option<String>,
    pub platform: Option<String>,
    pub message: Option<String>,
    pub default_namespace: Option<String>,
}

impl ClusterStatus {
    pub fn offline(id: &str) -> Self {
        Self { id: id.to_string(), status: "offline".into(), version: None, platform: None, message: None, default_namespace: None }
    }
}

/// Portado de freelens (cluster-connection.injectable.ts, MIT): depois de 3 falhas
/// de autenticação seguidas, as tentativas automáticas param até o usuário reconectar.
const MAX_AUTO_AUTH_RETRIES: u32 = 3;
const AUTH_BACKOFF_SECS: [i64; 2] = [60, 300];

#[derive(Default, Clone)]
pub struct AuthBackoff {
    failures: u32,
    next_allowed_at: i64,
}

impl AuthBackoff {
    pub fn blocks(&self, now: i64) -> bool {
        self.failures >= MAX_AUTO_AUTH_RETRIES || now < self.next_allowed_at
    }

    pub fn failed(&mut self, now: i64) {
        self.failures += 1;
        self.next_allowed_at = now + AUTH_BACKOFF_SECS[(self.failures as usize - 1).min(AUTH_BACKOFF_SECS.len() - 1)];
    }
}

pub fn is_credential_plugin_error(msg: &str) -> bool {
    let m = msg.to_lowercase();
    ["getting credentials", "exec plugin", "credential plugin", "exec:", "auth exec"].iter().any(|p| m.contains(p))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn automatic_attempts_wait_longer_and_then_stop() {
        let mut b = AuthBackoff::default();
        assert!(!b.blocks(0));
        b.failed(0);
        assert!(b.blocks(59) && !b.blocks(60));
        b.failed(60);
        assert!(b.blocks(359) && !b.blocks(360));
        b.failed(360);
        assert!(b.blocks(i64::MAX));
    }
}
