//! Sessão de login SSO (OIDC): tokens, validade e quando renovar.

use super::settings::SsoProfile;
use serde::{Deserialize, Serialize};

/// Renova quando faltar menos que isso. O kube-rs relê o tokenFile no máximo a
/// cada 60s, então a margem precisa ser maior que 60s.
const REFRESH_MARGIN_SECS: i64 = 150;

/// Resposta do endpoint de token.
#[derive(Debug, Clone, Deserialize)]
#[allow(dead_code)]
pub struct TokenResponse {
    pub access_token: String,
    #[serde(default)]
    pub id_token: Option<String>,
    #[serde(default)]
    pub refresh_token: Option<String>,
    #[serde(default)]
    pub expires_in: Option<i64>,
    /// Extensão do Keycloak: validade do refresh token (0 = offline token, sem prazo).
    #[serde(default)]
    pub refresh_expires_in: Option<i64>,
    #[serde(default)]
    pub token_type: Option<String>,
    #[serde(default)]
    pub scope: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Claims {
    #[serde(default)]
    pub sub: String,
    #[serde(default)]
    pub iss: String,
    #[serde(default)]
    pub exp: i64,
    #[serde(default)]
    pub nonce: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default, rename = "preferred_username")]
    pub preferred_username: Option<String>,
    #[serde(default)]
    pub groups: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub profile_id: String,
    pub issuer: String,
    pub client_id: String,
    pub access_token: String,
    pub id_token: Option<String>,
    pub refresh_token: Option<String>,
    pub expires_at: i64,
    #[serde(default)]
    pub issued_at: i64,
    pub refresh_expires_at: Option<i64>,
    pub claims: Claims,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SsoStatus {
    pub profile_id: String,
    pub logged_in: bool,
    pub logging_in: bool,
    pub user: Option<Claims>,
    pub expires_at: Option<i64>,
    pub refresh_expires_at: Option<i64>,
    pub error: Option<String>,
    /// URL de login em andamento, para o usuário abrir à mão se o navegador não abriu.
    pub login_url: Option<String>,
}

/// O que o provedor entregou num login ou numa renovação.
pub struct Grant {
    pub issuer: String,
    pub tokens: TokenResponse,
    /// `None` numa renovação sem id_token novo.
    pub claims: Option<Claims>,
}

/// Resultado do teste do issuer, antes de salvar o perfil.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveryCheck {
    pub issuer: String,
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    pub end_session_endpoint: Option<String>,
    pub pkce_s256: bool,
}

pub fn normalize_issuer(issuer: &str) -> String {
    issuer.trim().trim_end_matches('/').to_string()
}

impl Session {
    pub fn new(profile: &SsoProfile, grant: Grant, previous: Option<&Session>, now: i64) -> Self {
        let Grant { issuer, tokens: tr, claims } = grant;
        let claims = claims.or_else(|| previous.map(|p| p.claims.clone())).unwrap_or_default();
        let access_exp = now + tr.expires_in.unwrap_or(300);
        let expires_at = if profile.use_id_token && tr.id_token.is_some() && claims.exp > 0 { claims.exp } else { access_exp };
        let refresh_expires_at = match tr.refresh_expires_in {
            Some(0) => None, // offline token do Keycloak: sem prazo fixo
            Some(n) => Some(now + n),
            None => previous.and_then(|p| p.refresh_expires_at),
        };
        Self {
            profile_id: profile.id.clone(),
            issuer,
            client_id: profile.client_id.clone(),
            access_token: tr.access_token,
            id_token: tr.id_token.or_else(|| previous.and_then(|p| p.id_token.clone())),
            // Keycloak gira o refresh token; se não vier um novo, mantém o anterior.
            refresh_token: tr.refresh_token.or_else(|| previous.and_then(|p| p.refresh_token.clone())),
            expires_at,
            issued_at: now,
            refresh_expires_at,
            claims,
        }
    }

    /// O token que o apiserver recebe.
    pub fn bearer(&self, profile: &SsoProfile) -> &str {
        self.id_token.as_deref().filter(|_| profile.use_id_token).unwrap_or(&self.access_token)
    }

    /// O perfil ainda aponta para o provedor e o cliente desta sessão?
    pub fn belongs_to(&self, profile: &SsoProfile) -> bool {
        normalize_issuer(&self.issuer) == normalize_issuer(&profile.issuer_url) && self.client_id == profile.client_id
    }

    /// Margem proporcional à vida do token (tokens curtos não renovam a cada chamada).
    pub fn is_fresh(&self, now: i64) -> bool {
        let lifetime = if self.issued_at > 0 { self.expires_at - self.issued_at } else { 300 };
        self.expires_at - now > (lifetime / 3).clamp(10, REFRESH_MARGIN_SECS)
    }

    /// O refresh token, enquanto ainda vale.
    pub fn usable_refresh_token(&self, now: i64) -> Option<&str> {
        self.refresh_token.as_deref().filter(|_| self.refresh_expires_at.map(|r| r > now).unwrap_or(true))
    }

    pub fn is_usable(&self, now: i64) -> bool {
        self.expires_at > now || self.usable_refresh_token(now).is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grant(json: serde_json::Value, claims: Option<Claims>) -> Grant {
        Grant { issuer: "https://kc/realms/r".into(), tokens: serde_json::from_value(json).unwrap(), claims }
    }

    fn profile() -> SsoProfile {
        SsoProfile { id: "p".into(), issuer_url: "https://kc/realms/r/".into(), ..Default::default() }
    }

    #[test]
    fn the_id_token_sets_the_expiration_and_is_the_bearer() {
        let claims = Claims { exp: 1_090, ..Default::default() };
        let s = Session::new(&profile(), grant(serde_json::json!({"access_token": "a", "id_token": "i", "expires_in": 600}), Some(claims)), None, 1_000);
        assert_eq!((s.expires_at, s.bearer(&profile())), (1_090, "i"));
        assert_eq!(s.bearer(&SsoProfile { use_id_token: false, ..profile() }), "a");
        // Vale 90 s: renova quando faltam 30.
        assert!(s.is_fresh(1_059) && !s.is_fresh(1_060));
        assert!(s.belongs_to(&profile()));
        assert!(!s.belongs_to(&SsoProfile { client_id: "x".into(), ..profile() }));
    }

    #[test]
    fn a_renewal_keeps_what_the_provider_did_not_send() {
        let first = Session::new(&profile(), grant(serde_json::json!({"access_token": "a", "refresh_token": "r", "refresh_expires_in": 100}), Some(Claims { sub: "ana".into(), ..Default::default() })), None, 1_000);
        let next = Session::new(&profile(), grant(serde_json::json!({"access_token": "b"}), None), Some(&first), 1_050);
        assert_eq!((next.access_token.as_str(), next.refresh_token.as_deref(), next.claims.sub.as_str()), ("b", Some("r"), "ana"));
        assert_eq!(next.refresh_expires_at, Some(1_100));
        assert!(next.is_usable(1_099) && next.usable_refresh_token(1_100).is_none());
        // Token offline do Keycloak não tem prazo.
        let offline = Session::new(&profile(), grant(serde_json::json!({"access_token": "a", "refresh_token": "r", "refresh_expires_in": 0}), None), None, 0);
        assert!(offline.is_usable(i64::MAX));
    }
}
