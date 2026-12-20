//! Login SSO (OIDC) — pensado para Keycloak.
//!
//! Fluxo: authorization code + PKCE no navegador do sistema, callback em
//! http://localhost:PORTA, troca do código, validação do id_token pelo JWKS,
//! e refresh automático em segundo plano. O token vigente fica num arquivo 0600
//! que o kube-rs (e o kubectl/helm do terminal) leem via `tokenFile`, então a
//! renovação vale para conexões já abertas sem reconstruir nada.

pub mod callback;
pub mod oidc;

use crate::error::{AppError, AppResult};
use crate::settings::{SettingsStore, SsoProfile};
use crate::util::{now_secs, write_private};
use oidc::{Claims, ProviderMetadata, TokenResponse};
use parking_lot::{Mutex, RwLock};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio_util::sync::CancellationToken;

/// Renova quando faltar menos que isso. O kube-rs relê o tokenFile no máximo a
/// cada 60s, então a margem precisa ser maior que 60s.
const REFRESH_MARGIN_SECS: i64 = 150;
const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);

pub fn error_chain(e: &dyn std::error::Error) -> String {
    let mut s = e.to_string();
    let mut src = e.source();
    while let Some(x) = src {
        s.push_str(": ");
        s.push_str(&x.to_string());
        src = x.source();
    }
    s
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredSession {
    profile_id: String,
    issuer: String,
    client_id: String,
    access_token: String,
    id_token: Option<String>,
    refresh_token: Option<String>,
    expires_at: i64,
    #[serde(default)]
    issued_at: i64,
    refresh_expires_at: Option<i64>,
    claims: Claims,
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

type Opener = Arc<dyn Fn(&str) -> Result<(), String> + Send + Sync>;
type Notifier = Arc<dyn Fn(SsoStatus) + Send + Sync>;

pub struct SsoManager {
    dir: PathBuf,
    settings: Arc<SettingsStore>,
    sessions: RwLock<HashMap<String, StoredSession>>,
    meta: tokio::sync::Mutex<HashMap<String, ProviderMetadata>>,
    locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    pending: Mutex<HashMap<String, CancellationToken>>,
    login_urls: Mutex<HashMap<String, String>>,
    errors: Mutex<HashMap<String, String>>,
    generation: Mutex<HashMap<String, u64>>,
    opener: Opener,
    notify: Notifier,
}

impl SsoManager {
    pub fn new(dir: PathBuf, settings: Arc<SettingsStore>, opener: Opener, notify: Notifier) -> Self {
        let mut sessions = HashMap::new();
        if let Ok(rd) = std::fs::read_dir(&dir) {
            for e in rd.flatten() {
                let p = e.path();
                if p.extension().and_then(|x| x.to_str()) == Some("json") {
                    if let Some(s) = std::fs::read_to_string(&p).ok().and_then(|t| serde_json::from_str::<StoredSession>(&t).ok()) {
                        sessions.insert(s.profile_id.clone(), s);
                    }
                }
            }
        }
        Self {
            dir,
            settings,
            sessions: RwLock::new(sessions),
            meta: Default::default(),
            locks: Default::default(),
            pending: Default::default(),
            login_urls: Default::default(),
            errors: Default::default(),
            generation: Default::default(),
            opener,
            notify,
        }
    }

    pub fn profile(&self, id: &str) -> AppResult<SsoProfile> {
        self.settings
            .get()
            .sso_profiles
            .into_iter()
            .find(|p| p.id == id)
            .ok_or_else(|| AppError::msg(crate::trf!("sso: perfil {id} não existe", "sso: the profile {id} doesn't exist")))
    }

    /// Caminho do arquivo com o token vigente (lido via tokenFile).
    pub fn token_path(&self, profile_id: &str) -> PathBuf {
        self.dir.join(format!("{profile_id}.token"))
    }

    fn session_path(&self, profile_id: &str) -> PathBuf {
        self.dir.join(format!("{profile_id}.json"))
    }

    fn lock_for(&self, id: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.locks.lock().entry(id.to_string()).or_default().clone()
    }

    async fn metadata(&self, profile: &SsoProfile, http: &reqwest::Client) -> AppResult<ProviderMetadata> {
        let key = oidc::normalize_issuer(&profile.issuer_url);
        if let Some(m) = self.meta.lock().await.get(&key) {
            return Ok(m.clone());
        }
        let m = oidc::discover(http, &key).await?;
        self.meta.lock().await.insert(key, m.clone());
        Ok(m)
    }

    pub fn status(&self, profile_id: &str) -> SsoStatus {
        let s = self.sessions.read().get(profile_id).cloned();
        let now = now_secs();
        let usable = s.as_ref().map(|s| {
            s.expires_at > now || (s.refresh_token.is_some() && s.refresh_expires_at.map(|r| r > now).unwrap_or(true))
        });
        SsoStatus {
            profile_id: profile_id.to_string(),
            logged_in: usable.unwrap_or(false),
            logging_in: self.pending.lock().contains_key(profile_id),
            user: s.as_ref().map(|s| s.claims.clone()),
            expires_at: s.as_ref().map(|s| s.expires_at),
            refresh_expires_at: s.as_ref().and_then(|s| s.refresh_expires_at),
            error: self.errors.lock().get(profile_id).cloned(),
            login_url: self.login_urls.lock().get(profile_id).cloned(),
        }
    }

    pub fn status_all(&self) -> Vec<SsoStatus> {
        self.settings.get().sso_profiles.iter().map(|p| self.status(&p.id)).collect()
    }

    fn emit(&self, id: &str) {
        (self.notify)(self.status(id));
    }

    fn save(&self, profile: &SsoProfile, s: StoredSession) -> AppResult<()> {
        let bearer = if profile.use_id_token { s.id_token.clone().unwrap_or_else(|| s.access_token.clone()) } else { s.access_token.clone() };
        write_private(&self.token_path(&profile.id), bearer.as_bytes())?;
        write_private(&self.session_path(&profile.id), serde_json::to_string(&s)?.as_bytes())?;
        self.sessions.write().insert(profile.id.clone(), s);
        self.errors.lock().remove(&profile.id);
        *self.generation.lock().entry(profile.id.clone()).or_default() += 1;
        Ok(())
    }

    fn build_session(
        &self,
        profile: &SsoProfile,
        meta: &ProviderMetadata,
        tr: TokenResponse,
        claims: Claims,
        previous: Option<&StoredSession>,
    ) -> StoredSession {
        let now = now_secs();
        let access_exp = now + tr.expires_in.unwrap_or(300);
        let expires_at = if profile.use_id_token && tr.id_token.is_some() && claims.exp > 0 { claims.exp } else { access_exp };
        let refresh_expires_at = match tr.refresh_expires_in {
            Some(0) => None, // offline token do Keycloak: sem prazo fixo
            Some(n) => Some(now + n),
            None => previous.and_then(|p| p.refresh_expires_at),
        };
        StoredSession {
            profile_id: profile.id.clone(),
            issuer: meta.issuer.clone(),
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

    /// Login interativo. Abre o navegador e espera o callback.
    pub async fn login(&self, profile_id: &str) -> AppResult<SsoStatus> {
        let profile = self.profile(profile_id)?;
        let lock = self.lock_for(profile_id);
        let _g = lock.lock().await;
        let cancel = CancellationToken::new();
        self.pending.lock().insert(profile_id.to_string(), cancel.clone());
        self.errors.lock().remove(profile_id);
        self.emit(profile_id);
        let res = self.login_inner(&profile, cancel).await;
        self.pending.lock().remove(profile_id);
        self.login_urls.lock().remove(profile_id);
        if let Err(e) = &res {
            self.errors.lock().insert(profile_id.to_string(), e.to_string());
        }
        self.emit(profile_id);
        res.map(|_| self.status(profile_id))
    }

    pub fn cancel_login(&self, profile_id: &str) {
        if let Some(c) = self.pending.lock().remove(profile_id) {
            c.cancel();
        }
    }

    async fn login_inner(&self, profile: &SsoProfile, cancel: CancellationToken) -> AppResult<()> {
        let http = oidc::http_client(profile)?;
        let meta = self.metadata(profile, &http).await?;
        if let Some(methods) = &meta.code_challenge_methods_supported {
            if !methods.iter().any(|m| m == "S256") {
                tracing::warn!("provedor não anuncia PKCE S256; tentando mesmo assim");
            }
        }
        let redirect_uri = format!("http://localhost:{}", profile.redirect_port);
        let mut adjusted = profile.clone();
        adjusted.scopes = oidc::accepted_scopes(&meta, profile, &redirect_uri).await?;
        if adjusted.scopes != profile.scopes {
            tracing::info!("escopos aceitos pelo cliente: {:?} (o perfil pedia {:?})", adjusted.scopes, profile.scopes);
            // A renovação do token usa os mesmos escopos, então o perfil guarda os aceitos.
            self.settings.update(|s| {
                if let Some(p) = s.sso_profiles.iter_mut().find(|p| p.id == profile.id) {
                    p.scopes = adjusted.scopes.clone();
                }
            })?;
        }
        let profile = &adjusted;
        let pk = oidc::pkce();
        let state = oidc::random_string(32);
        let nonce = oidc::random_string(32);
        let listeners = callback::bind(profile.redirect_port).await?;
        let url = oidc::authorization_url(&meta, profile, &redirect_uri, &state, &nonce, &pk.challenge)?;
        // Se o navegador não abrir, o login continua esperando: a interface mostra o link
        // para o usuário abrir à mão (o kubelogin faz o mesmo imprimindo a URL).
        self.login_urls.lock().insert(profile.id.clone(), url.clone());
        if let Err(e) = (self.opener)(&url) {
            tracing::warn!("não consegui abrir o navegador: {e}");
            self.errors.lock().insert(profile.id.clone(), crate::i18n::tr("O navegador não abriu sozinho. Abra o link de login à mão.", "The browser didn't open automatically. Open the login link manually.").into());
        }
        self.emit(&profile.id);

        let cb = tokio::select! {
            r = callback::wait_for_code(listeners, state) => r?,
            _ = tokio::time::sleep(LOGIN_TIMEOUT) => return Err(AppError::msg(crate::i18n::tr("sso: o login não foi concluído em 5 minutos", "sso: the login was not completed within 5 minutes"))),
            _ = cancel.cancelled() => return Err(AppError::msg(crate::i18n::tr("sso: login cancelado", "sso: login canceled"))),
        };
        let tr = oidc::exchange_code(&http, &meta, profile, &cb.code, &redirect_uri, &pk.verifier).await?;
        let claims = match &tr.id_token {
            Some(id) => {
                let c = oidc::verify_id_token(&http, &meta, profile, id).await?;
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
            None => oidc::peek_claims(&tr.access_token).unwrap_or_default(),
        };
        let session = self.build_session(profile, &meta, tr, claims, None);
        self.save(profile, session)
    }

    /// Garante um token válido e devolve o caminho do tokenFile.
    pub async fn ensure_fresh(&self, profile_id: &str) -> AppResult<PathBuf> {
        let profile = self.profile(profile_id)?;
        let lock = self.lock_for(profile_id);
        let _g = lock.lock().await;
        let Some(sess) = self.sessions.read().get(profile_id).cloned() else {
            return Err(AppError::msg(crate::trf!("sso:login_required Faça login no perfil SSO \"{}\"", "sso:login_required Log in to the SSO profile \"{}\"", profile.name)));
        };
        let now = now_secs();
        let same_client = oidc::normalize_issuer(&sess.issuer) == oidc::normalize_issuer(&profile.issuer_url)
            && sess.client_id == profile.client_id;
        if !same_client {
            return Err(AppError::msg(crate::trf!("sso:login_required O perfil \"{}\" mudou; faça login de novo", "sso:login_required The profile \"{}\" has changed; log in again", profile.name)));
        }
        // Margem proporcional à vida do token (tokens curtos não renovam a cada chamada).
        let lifetime = if sess.issued_at > 0 { sess.expires_at - sess.issued_at } else { 300 };
        let margin = (lifetime / 3).clamp(10, REFRESH_MARGIN_SECS);
        if sess.expires_at - now > margin && self.token_path(profile_id).exists() {
            return Ok(self.token_path(profile_id));
        }
        let Some(rt) = sess.refresh_token.clone().filter(|_| sess.refresh_expires_at.map(|r| r > now).unwrap_or(true)) else {
            return Err(AppError::msg(crate::trf!("sso:login_required A sessão de \"{}\" expirou", "sso:login_required The session for \"{}\" has expired", profile.name)));
        };
        let http = oidc::http_client(&profile)?;
        let meta = self.metadata(&profile, &http).await?;
        match oidc::refresh(&http, &meta, &profile, &rt).await {
            Ok(tr) => {
                let claims = match &tr.id_token {
                    Some(id) => oidc::verify_id_token(&http, &meta, &profile, id).await?,
                    None => sess.claims.clone(),
                };
                let s = self.build_session(&profile, &meta, tr, claims, Some(&sess));
                self.save(&profile, s)?;
                self.emit(profile_id);
                Ok(self.token_path(profile_id))
            }
            Err(e) => {
                if e.to_string().starts_with("sso:invalid_grant") {
                    // Sessão encerrada no Keycloak (logout, revogação, SSO Session Max).
                    self.forget(profile_id);
                }
                self.errors.lock().insert(profile_id.to_string(), e.to_string());
                self.emit(profile_id);
                Err(e)
            }
        }
    }

    fn forget(&self, profile_id: &str) {
        *self.generation.lock().entry(profile_id.to_string()).or_default() += 1;
        self.sessions.write().remove(profile_id);
        let _ = std::fs::remove_file(self.session_path(profile_id));
        let _ = std::fs::remove_file(self.token_path(profile_id));
    }

    /// Encerra a sessão no provedor (quando possível) e apaga os tokens locais.
    pub async fn logout(&self, profile_id: &str) -> AppResult<SsoStatus> {
        let profile = self.profile(profile_id)?;
        let sess = self.sessions.read().get(profile_id).cloned();
        if let Some(s) = sess {
            if let (Ok(http), Some(rt)) = (oidc::http_client(&profile), s.refresh_token.clone()) {
                if let Ok(meta) = self.metadata(&profile, &http).await {
                    let mut form = vec![("client_id", profile.client_id.clone()), ("refresh_token", rt)];
                    if let Some(sec) = profile.client_secret.clone().filter(|s| !s.is_empty()) {
                        form.push(("client_secret", sec));
                    }
                    // Keycloak aceita POST no end_session_endpoint com refresh_token (logout sem navegador).
                    let target = meta.end_session_endpoint.clone().or(meta.revocation_endpoint.clone());
                    if let Some(url) = target {
                        if let Err(e) = http.post(url).form(&form).send().await {
                            tracing::warn!("logout no provedor falhou: {e}");
                        }
                    }
                }
            }
        }
        self.forget(profile_id);
        self.errors.lock().remove(profile_id);
        self.emit(profile_id);
        Ok(self.status(profile_id))
    }

    /// Laço de renovação em segundo plano.
    pub fn spawn_refresher(self: &Arc<Self>) {
        let me = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(30)).await;
                let ids: Vec<String> = me.sessions.read().keys().cloned().collect();
                for id in ids {
                    if me.profile(&id).is_err() {
                        continue;
                    }
                    if let Err(e) = me.ensure_fresh(&id).await {
                        tracing::info!("refresh SSO {id}: {e}");
                    }
                }
            }
        });
    }

    /// Muda sempre que o token do perfil é trocado (login ou refresh).
    pub fn generation(&self, profile_id: &str) -> u64 {
        self.generation.lock().get(profile_id).copied().unwrap_or(0)
    }

    pub fn remove_profile_data(&self, profile_id: &str) {
        self.forget(profile_id);
    }
}
