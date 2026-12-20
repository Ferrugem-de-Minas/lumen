//! Login OIDC: authorization code + PKCE no navegador do sistema, callback em
//! http://localhost:PORTA, troca do código e validação do id_token pelo JWKS.

mod callback;
mod client;

use std::collections::HashMap;
use std::time::Duration;

use async_trait::async_trait;
use tokio_util::sync::CancellationToken;

use crate::application::ports::{IdentityProvider, LoginProgress, RefreshError};
use crate::domain::settings::SsoProfile;
use crate::domain::sso::{normalize_issuer, DiscoveryCheck, Grant};
use crate::domain::{AppError, AppResult};
use client::ProviderMetadata;

const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Default)]
pub struct OidcProvider {
    /// issuer → metadados já lidos.
    metadata: tokio::sync::Mutex<HashMap<String, ProviderMetadata>>,
}

impl OidcProvider {
    async fn metadata(&self, profile: &SsoProfile, http: &reqwest::Client) -> AppResult<ProviderMetadata> {
        let key = normalize_issuer(&profile.issuer_url);
        if let Some(m) = self.metadata.lock().await.get(&key) {
            return Ok(m.clone());
        }
        let m = client::discover(http, &key).await?;
        self.metadata.lock().await.insert(key, m.clone());
        Ok(m)
    }
}

#[async_trait]
impl IdentityProvider for OidcProvider {
    async fn login(&self, profile: &SsoProfile, progress: &dyn LoginProgress, cancel: CancellationToken) -> AppResult<Grant> {
        let http = client::http_client(profile)?;
        let meta = self.metadata(profile, &http).await?;
        if !meta.supports_s256() {
            tracing::warn!("provedor não anuncia PKCE S256; tentando mesmo assim");
        }
        let redirect_uri = format!("http://localhost:{}", profile.redirect_port);
        let scopes = client::accepted_scopes(&meta, profile, &redirect_uri).await?;
        if scopes != profile.scopes {
            tracing::info!("escopos aceitos pelo cliente: {scopes:?} (o perfil pedia {:?})", profile.scopes);
            progress.scopes_accepted(&scopes)?;
        }
        let profile = &SsoProfile { scopes, ..profile.clone() };
        let pk = client::pkce();
        let state = client::random_string(32);
        let nonce = client::random_string(32);
        let listeners = callback::bind(profile.redirect_port).await?;
        progress.page_ready(&client::authorization_url(&meta, profile, &redirect_uri, &state, &nonce, &pk.challenge)?);

        let cb = tokio::select! {
            r = callback::wait_for_code(listeners, state) => r?,
            _ = tokio::time::sleep(LOGIN_TIMEOUT) => return Err(AppError::msg(crate::i18n::tr("sso: o login não foi concluído em 5 minutos", "sso: the login was not completed within 5 minutes"))),
            _ = cancel.cancelled() => return Err(AppError::msg(crate::i18n::tr("sso: login cancelado", "sso: login canceled"))),
        };
        let tokens = client::exchange_code(&http, &meta, profile, &cb.code, &redirect_uri, &pk.verifier).await?;
        let claims = match &tokens.id_token {
            Some(id) => {
                let c = client::verify_id_token(&http, &meta, profile, id).await?;
                if c.nonce.as_deref() != Some(nonce.as_str()) {
                    return Err(AppError::msg(crate::i18n::tr("sso: nonce do id_token não confere", "sso: the id_token nonce doesn't match")));
                }
                c
            }
            None if profile.use_id_token => {
                return Err(AppError::msg(
                    crate::i18n::tr("sso: o provedor não devolveu id_token. Confira se o escopo 'openid' está liberado no cliente do Keycloak", "sso: the provider didn't return an id_token. Check that the 'openid' scope is allowed for the Keycloak client"),
                ))
            }
            None => client::peek_claims(&tokens.access_token).unwrap_or_default(),
        };
        Ok(Grant { issuer: meta.issuer, tokens, claims: Some(claims) })
    }

    async fn refresh(&self, profile: &SsoProfile, refresh_token: &str) -> Result<Grant, RefreshError> {
        let http = client::http_client(profile)?;
        let meta = self.metadata(profile, &http).await?;
        let tokens = client::refresh(&http, &meta, profile, refresh_token).await.map_err(RefreshError::Refused)?;
        let claims = match &tokens.id_token {
            Some(id) => Some(client::verify_id_token(&http, &meta, profile, id).await?),
            None => None,
        };
        Ok(Grant { issuer: meta.issuer, tokens, claims })
    }

    async fn logout(&self, profile: &SsoProfile, refresh_token: &str) {
        let Ok(http) = client::http_client(profile) else { return };
        let Ok(meta) = self.metadata(profile, &http).await else { return };
        let mut form = vec![("client_id", profile.client_id.as_str()), ("refresh_token", refresh_token)];
        if let Some(secret) = profile.client_secret.as_deref().filter(|s| !s.is_empty()) {
            form.push(("client_secret", secret));
        }
        // Keycloak aceita POST no end_session_endpoint com refresh_token (logout sem navegador).
        if let Some(url) = meta.end_session_endpoint.or(meta.revocation_endpoint) {
            if let Err(e) = http.post(url).form(&form).send().await {
                tracing::warn!("logout no provedor falhou: {e}");
            }
        }
    }

    async fn check(&self, profile: &SsoProfile) -> AppResult<DiscoveryCheck> {
        let m = client::discover(&client::http_client(profile)?, &profile.issuer_url).await?;
        Ok(DiscoveryCheck {
            pkce_s256: m.supports_s256(),
            issuer: m.issuer,
            authorization_endpoint: m.authorization_endpoint,
            token_endpoint: m.token_endpoint,
            end_session_endpoint: m.end_session_endpoint,
        })
    }
}
