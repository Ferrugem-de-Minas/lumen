//! Cliente OIDC: discovery, PKCE, troca de código, refresh e validação do id_token.
//! Testado com Keycloak; segue as RFCs, então serve para outros provedores OIDC.

use crate::error::{AppError, AppResult};
use crate::settings::SsoProfile;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::Rng;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ProviderMetadata {
    pub issuer: String,
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    pub jwks_uri: String,
    #[serde(default)]
    pub userinfo_endpoint: Option<String>,
    #[serde(default)]
    pub end_session_endpoint: Option<String>,
    #[serde(default)]
    pub revocation_endpoint: Option<String>,
    #[serde(default)]
    pub code_challenge_methods_supported: Option<Vec<String>>,
}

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

#[derive(Debug, Deserialize)]
struct TokenError {
    error: String,
    #[serde(default)]
    error_description: Option<String>,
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

pub struct Pkce {
    pub verifier: String,
    pub challenge: String,
}

pub fn random_string(len: usize) -> String {
    // Conjunto "unreserved" da RFC 7636.
    const CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
    let mut rng = rand::rngs::OsRng;
    (0..len).map(|_| CHARS[rng.gen_range(0..CHARS.len())] as char).collect()
}

pub fn pkce() -> Pkce {
    let verifier = random_string(64);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    Pkce { verifier, challenge }
}

pub fn http_client(profile: &SsoProfile) -> AppResult<reqwest::Client> {
    Ok(client_builder(profile)?.build()?)
}

fn client_builder(profile: &SsoProfile) -> AppResult<reqwest::ClientBuilder> {
    let mut b = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .user_agent(concat!("lumen/", env!("CARGO_PKG_VERSION")));
    if let Some(ca) = profile.ca_file.as_ref().filter(|s| !s.trim().is_empty()) {
        let pem = std::fs::read(crate::kubeconfig::expand_home(ca))
            .map_err(|e| AppError::msg(crate::trf!("sso: não consegui ler a CA {ca}: {e}", "sso: couldn't read the CA {ca}: {e}")))?;
        for cert in reqwest::Certificate::from_pem_bundle(&pem)? {
            b = b.add_root_certificate(cert);
        }
    }
    Ok(b)
}

pub fn normalize_issuer(issuer: &str) -> String {
    issuer.trim().trim_end_matches('/').to_string()
}

pub async fn discover(http: &reqwest::Client, issuer: &str) -> AppResult<ProviderMetadata> {
    let issuer = normalize_issuer(issuer);
    let url = format!("{issuer}/.well-known/openid-configuration");
    let resp = http.get(&url).send().await.map_err(|e| {
        AppError::msg(crate::trf!("sso: não consegui acessar o issuer {issuer}: {}", "sso: couldn't reach the issuer {issuer}: {}", crate::sso::error_chain(&e)))
    })?;
    if !resp.status().is_success() {
        return Err(AppError::msg(crate::trf!(
            "sso: o issuer respondeu {} em {url}. No Keycloak o issuer é https://HOST/realms/NOME_DO_REALM", "sso: the issuer responded {} at {url}. In Keycloak the issuer is https://HOST/realms/REALM_NAME",
            resp.status()
        )));
    }
    let meta: ProviderMetadata = resp.json().await?;
    if normalize_issuer(&meta.issuer) != issuer {
        return Err(AppError::msg(crate::trf!(
            "sso: o issuer anunciado ({}) é diferente do configurado ({issuer})", "sso: the announced issuer ({}) is different from the configured one ({issuer})",
            meta.issuer
        )));
    }
    Ok(meta)
}

pub fn authorization_url(
    meta: &ProviderMetadata,
    profile: &SsoProfile,
    redirect_uri: &str,
    state: &str,
    nonce: &str,
    challenge: &str,
) -> AppResult<String> {
    let mut url = url::Url::parse(&meta.authorization_endpoint).map_err(|e| AppError::msg(e.to_string()))?;
    let scopes = scope_string(&profile.scopes);
    {
        let mut q = url.query_pairs_mut();
        q.append_pair("response_type", "code")
            .append_pair("client_id", &profile.client_id)
            .append_pair("redirect_uri", redirect_uri)
            .append_pair("scope", &scopes)
            .append_pair("state", state)
            .append_pair("nonce", nonce)
            .append_pair("code_challenge", challenge)
            .append_pair("code_challenge_method", "S256");
        for (k, v) in &profile.extra_auth_params {
            q.append_pair(k, v);
        }
    }
    Ok(url.to_string())
}

pub fn scope_string(scopes: &[String]) -> String {
    let mut v: Vec<&str> = vec!["openid"];
    for s in scopes {
        let s = s.trim();
        if !s.is_empty() && !v.contains(&s) {
            v.push(s);
        }
    }
    v.join(" ")
}

/// Escopos que o Lumen acrescenta por conveniência; o login funciona sem eles.
const OPTIONAL_SCOPES: [&str; 3] = ["profile", "email", "offline_access"];

/// A RFC 6749 manda `invalid_scope`, mas o Keycloak antigo responde
/// `invalid_request` com "Invalid scopes: ...".
pub fn is_scope_error(error: &str, description: &str) -> bool {
    error == "invalid_scope" || description.to_lowercase().contains("invalid scope")
}

/// O provedor recusa escopos antes de mostrar a tela de login, redirecionando com o erro.
/// Na dúvida (rede, resposta inesperada) responde que não recusou e o login segue normal.
async fn scopes_refused(http: &reqwest::Client, meta: &ProviderMetadata, profile: &SsoProfile, redirect_uri: &str, scopes: Vec<String>) -> bool {
    let profile = SsoProfile { scopes, ..profile.clone() };
    let Ok(url) = authorization_url(meta, &profile, redirect_uri, &random_string(32), &random_string(32), &pkce().challenge) else {
        return false;
    };
    let Ok(resp) = http.get(url).send().await else { return false };
    let Some(target) = resp.headers().get("location").and_then(|l| l.to_str().ok()) else { return false };
    let Ok(target) = url::Url::parse(target) else { return false };
    let get = |k: &str| target.query_pairs().find(|(n, _)| n == k).map(|(_, v)| v.into_owned()).unwrap_or_default();
    target.as_str().starts_with(redirect_uri) && is_scope_error(&get("error"), &get("error_description"))
}

/// Escopos do perfil que o cliente aceita. Tira os opcionais recusados; se a recusa for de um
/// escopo pedido de propósito (ex.: groups), devolve erro dizendo qual.
pub async fn accepted_scopes(meta: &ProviderMetadata, profile: &SsoProfile, redirect_uri: &str) -> AppResult<Vec<String>> {
    let http = client_builder(profile)?.redirect(reqwest::redirect::Policy::none()).build()?;
    if !scopes_refused(&http, meta, profile, redirect_uri, profile.scopes.clone()).await {
        return Ok(profile.scopes.clone());
    }
    let mut accepted = vec![];
    let mut required = vec![];
    for s in scope_string(&profile.scopes).split(' ') {
        if s == "openid" || !scopes_refused(&http, meta, profile, redirect_uri, vec![s.to_string()]).await {
            accepted.push(s.to_string());
        } else if !OPTIONAL_SCOPES.contains(&s) {
            required.push(s.to_string());
        }
    }
    if !required.is_empty() {
        return Err(AppError::msg(crate::trf!(
            "sso: o cliente {} não aceita o escopo {}. Remova-o do perfil (Configurações → Login SSO) ou libere-o no Keycloak, na aba Client scopes", "sso: the client {} doesn't accept the scope {}. Remove it from the profile (Settings → SSO login) or allow it in Keycloak, in the Client scopes tab",
            profile.client_id,
            required.join(", ")
        )));
    }
    Ok(accepted)
}

async fn token_request(
    http: &reqwest::Client,
    meta: &ProviderMetadata,
    profile: &SsoProfile,
    mut form: Vec<(&str, String)>,
) -> AppResult<TokenResponse> {
    form.push(("client_id", profile.client_id.clone()));
    if let Some(secret) = profile.client_secret.as_ref().filter(|s| !s.is_empty()) {
        form.push(("client_secret", secret.clone()));
    }
    let resp = http.post(&meta.token_endpoint).form(&form).send().await?;
    let status = resp.status();
    let body = resp.text().await?;
    if !status.is_success() {
        if let Ok(e) = serde_json::from_str::<TokenError>(&body) {
            let prefix = if e.error == "invalid_grant" { "sso:invalid_grant" } else { "sso:" };
            return Err(AppError::msg(format!(
                "{prefix} {} {}",
                e.error,
                e.error_description.unwrap_or_default()
            )));
        }
        return Err(AppError::msg(crate::trf!("sso: o endpoint de token respondeu {status}: {body}", "sso: the token endpoint responded {status}: {body}")));
    }
    Ok(serde_json::from_str(&body)?)
}

pub async fn exchange_code(
    http: &reqwest::Client,
    meta: &ProviderMetadata,
    profile: &SsoProfile,
    code: &str,
    redirect_uri: &str,
    verifier: &str,
) -> AppResult<TokenResponse> {
    token_request(
        http,
        meta,
        profile,
        vec![
            ("grant_type", "authorization_code".into()),
            ("code", code.into()),
            ("redirect_uri", redirect_uri.into()),
            ("code_verifier", verifier.into()),
        ],
    )
    .await
}

pub async fn refresh(
    http: &reqwest::Client,
    meta: &ProviderMetadata,
    profile: &SsoProfile,
    refresh_token: &str,
) -> AppResult<TokenResponse> {
    token_request(
        http,
        meta,
        profile,
        vec![
            ("grant_type", "refresh_token".into()),
            ("refresh_token", refresh_token.into()),
            ("scope", scope_string(&profile.scopes)),
        ],
    )
    .await
}

/// Valida assinatura (JWKS), issuer, audience e expiração do id_token.
pub async fn verify_id_token(
    http: &reqwest::Client,
    meta: &ProviderMetadata,
    profile: &SsoProfile,
    id_token: &str,
) -> AppResult<Claims> {
    use jsonwebtoken::{decode, decode_header, jwk::JwkSet, DecodingKey, Validation};
    let header = decode_header(id_token).map_err(|e| AppError::msg(crate::trf!("sso: id_token inválido: {e}", "sso: invalid id_token: {e}")))?;
    let jwks: JwkSet = http.get(&meta.jwks_uri).send().await?.error_for_status()?.json().await?;
    let jwk = match &header.kid {
        Some(kid) => jwks.find(kid),
        None => jwks.keys.first(),
    }
    .ok_or_else(|| AppError::msg(crate::i18n::tr("sso: chave do id_token não está no JWKS do provedor", "sso: the id_token key is not in the provider's JWKS")))?;
    let key = DecodingKey::from_jwk(jwk).map_err(|e| AppError::msg(crate::trf!("sso: JWK inválida: {e}", "sso: invalid JWK: {e}")))?;
    let mut v = Validation::new(header.alg);
    v.set_issuer(&[meta.issuer.as_str()]);
    v.set_audience(&[profile.client_id.as_str()]);
    v.leeway = 30;
    let data = decode::<Claims>(id_token, &key, &v).map_err(|e| AppError::msg(crate::trf!("sso: id_token rejeitado: {e}", "sso: id_token rejected: {e}")))?;
    Ok(data.claims)
}

/// Lê as claims sem validar (só para exibir; o apiserver valida de verdade).
pub fn peek_claims(token: &str) -> Option<Claims> {
    let payload = token.split('.').nth(1)?;
    let bytes = URL_SAFE_NO_PAD.decode(payload.trim_end_matches('=')).ok()?;
    serde_json::from_slice(&bytes).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_matches_rfc7636_shape() {
        let p = pkce();
        assert_eq!(p.verifier.len(), 64);
        assert_eq!(p.challenge.len(), 43);
        assert_eq!(p.challenge, URL_SAFE_NO_PAD.encode(Sha256::digest(p.verifier.as_bytes())));
    }

    #[test]
    fn rfc7636_appendix_b() {
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        assert_eq!(challenge, "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    }

    #[test]
    fn scope_always_has_openid_once() {
        assert_eq!(scope_string(&["email".into(), "openid".into(), " ".into()]), "openid email");
    }

    /// Provedor falso que só aceita `openid` e `profile` e responde como o Keycloak antigo.
    async fn provider() -> ProviderMetadata {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", l.local_addr().unwrap());
        let endpoint = format!("{base}/auth");
        tokio::spawn(async move {
            while let Ok((mut sock, _)) = l.accept().await {
                let mut buf = vec![0u8; 8192];
                let n = sock.read(&mut buf).await.unwrap();
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                let url = url::Url::parse(&format!("http://x{}", req.split_whitespace().nth(1).unwrap())).unwrap();
                let scope = url.query_pairs().find(|(k, _)| k == "scope").unwrap().1.into_owned();
                let head = if scope.split(' ').all(|s| ["openid", "profile"].contains(&s)) {
                    "HTTP/1.1 200 OK".to_string()
                } else {
                    let d = scope.replace(' ', "+");
                    format!("HTTP/1.1 302 Found\r\nLocation: http://localhost:8000/?error=invalid_request&error_description=Invalid+scopes%3A+{d}")
                };
                let _ = sock.write_all(format!("{head}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()).await;
            }
        });
        serde_json::from_value(serde_json::json!({
            "issuer": base, "authorization_endpoint": endpoint, "token_endpoint": endpoint, "jwks_uri": endpoint
        }))
        .unwrap()
    }

    async fn accepted(scopes: &[&str]) -> AppResult<Vec<String>> {
        let profile = SsoProfile { scopes: scopes.iter().map(|s| s.to_string()).collect(), ..Default::default() };
        accepted_scopes(&provider().await, &profile, "http://localhost:8000").await
    }

    #[tokio::test]
    async fn drops_only_refused_optional_scopes() {
        assert_eq!(accepted(&["openid", "profile", "email"]).await.unwrap(), ["openid", "profile"]);
        assert_eq!(accepted(&["openid", "profile"]).await.unwrap(), ["openid", "profile"]);
    }

    #[tokio::test]
    async fn refused_required_scope_is_named() {
        let e = accepted(&["openid", "email", "groups"]).await.unwrap_err().to_string();
        assert!(e.contains("não aceita o escopo groups."), "{e}");
    }

    #[test]
    fn recognizes_scope_errors() {
        assert!(is_scope_error("invalid_scope", ""));
        assert!(is_scope_error("invalid_request", "Invalid scopes: openid email"));
        assert!(!is_scope_error("invalid_request", "Missing parameter: code_challenge"));
    }

}
