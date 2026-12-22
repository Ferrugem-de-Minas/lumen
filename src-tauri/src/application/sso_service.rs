use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use parking_lot::{Mutex, RwLock};
use tokio_util::sync::CancellationToken;

use super::ports::{BrowserOpener, EventSink, IdentityProvider, LoginProgress, RefreshError, SessionStore};
use super::{now_secs, SettingsService};
use crate::domain::settings::SsoProfile;
use crate::domain::sso::{Session, SsoStatus};
use crate::domain::{AppError, AppResult};

/// Login SSO (OIDC) — pensado para Keycloak.
///
/// O token vigente fica num arquivo 0600 que o kube-rs (e o kubectl/helm do terminal)
/// leem via `tokenFile`, então a renovação vale para conexões já abertas sem
/// reconstruir nada.
pub struct SsoService {
    settings: Arc<SettingsService>,
    store: Arc<dyn SessionStore>,
    provider: Arc<dyn IdentityProvider>,
    browser: Arc<dyn BrowserOpener>,
    events: Arc<dyn EventSink>,
    sessions: RwLock<HashMap<String, Session>>,
    /// Um login ou renovação por perfil de cada vez.
    locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    pending: Mutex<HashMap<String, CancellationToken>>,
    login_urls: Mutex<HashMap<String, String>>,
    errors: Mutex<HashMap<String, String>>,
    generation: Mutex<HashMap<String, u64>>,
}

impl SsoService {
    pub fn new(
        settings: Arc<SettingsService>,
        store: Arc<dyn SessionStore>,
        provider: Arc<dyn IdentityProvider>,
        browser: Arc<dyn BrowserOpener>,
        events: Arc<dyn EventSink>,
    ) -> Self {
        let sessions = store.load_all().into_iter().map(|s| (s.profile_id.clone(), s)).collect();
        Self {
            settings,
            store,
            provider,
            browser,
            events,
            sessions: RwLock::new(sessions),
            locks: Default::default(),
            pending: Default::default(),
            login_urls: Default::default(),
            errors: Default::default(),
            generation: Default::default(),
        }
    }

    /// Caminho do arquivo com o token vigente (lido via tokenFile).
    pub fn token_path(&self, profile_id: &str) -> PathBuf {
        self.store.token_path(profile_id)
    }

    fn lock_for(&self, id: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.locks.lock().entry(id.to_string()).or_default().clone()
    }

    pub fn status(&self, profile_id: &str) -> SsoStatus {
        let session = self.sessions.read().get(profile_id).cloned();
        SsoStatus {
            profile_id: profile_id.to_string(),
            logged_in: session.as_ref().is_some_and(|s| s.is_usable(now_secs())),
            logging_in: self.pending.lock().contains_key(profile_id),
            expires_at: session.as_ref().map(|s| s.expires_at),
            refresh_expires_at: session.as_ref().and_then(|s| s.refresh_expires_at),
            user: session.map(|s| s.claims),
            error: self.errors.lock().get(profile_id).cloned(),
            login_url: self.login_urls.lock().get(profile_id).cloned(),
        }
    }

    pub fn status_all(&self) -> Vec<SsoStatus> {
        self.settings.get().sso_profiles.iter().map(|p| self.status(&p.id)).collect()
    }

    fn notify(&self, id: &str) {
        self.events.sso(self.status(id));
    }

    fn set_error(&self, id: &str, message: String) {
        self.errors.lock().insert(id.to_string(), message);
    }

    fn save(&self, profile: &SsoProfile, session: Session) -> AppResult<()> {
        self.store.save(&session, session.bearer(profile))?;
        self.sessions.write().insert(profile.id.clone(), session);
        self.errors.lock().remove(&profile.id);
        self.next_generation(&profile.id);
        Ok(())
    }

    /// Login interativo. Abre o navegador e espera ele voltar.
    pub async fn login(&self, profile_id: &str) -> AppResult<SsoStatus> {
        let profile = self.settings.sso_profile(profile_id)?;
        let lock = self.lock_for(profile_id);
        let _guard = lock.lock().await;
        let cancel = CancellationToken::new();
        self.pending.lock().insert(profile_id.to_string(), cancel.clone());
        self.errors.lock().remove(profile_id);
        self.notify(profile_id);
        let result = match self.provider.login(&profile, &Progress { sso: self, profile_id }, cancel).await {
            Ok(grant) => self.save(&profile, Session::new(&profile, grant, None, now_secs())),
            Err(e) => Err(e),
        };
        self.pending.lock().remove(profile_id);
        self.login_urls.lock().remove(profile_id);
        if let Err(e) = &result {
            self.set_error(profile_id, e.to_string());
        }
        self.notify(profile_id);
        result.map(|_| self.status(profile_id))
    }

    pub fn cancel_login(&self, profile_id: &str) {
        if let Some(c) = self.pending.lock().remove(profile_id) {
            c.cancel();
        }
    }

    /// Garante um token válido e devolve o caminho do tokenFile.
    pub async fn ensure_fresh(&self, profile_id: &str) -> AppResult<PathBuf> {
        let profile = self.settings.sso_profile(profile_id)?;
        let lock = self.lock_for(profile_id);
        let _guard = lock.lock().await;
        let Some(session) = self.sessions.read().get(profile_id).cloned() else {
            return Err(AppError::msg(crate::trf!("sso:login_required Faça login no perfil SSO \"{}\"", "sso:login_required Log in to the SSO profile \"{}\"", profile.name)));
        };
        if !session.belongs_to(&profile) {
            return Err(AppError::msg(crate::trf!("sso:login_required O perfil \"{}\" mudou; faça login de novo", "sso:login_required The profile \"{}\" has changed; log in again", profile.name)));
        }
        let now = now_secs();
        if session.is_fresh(now) && self.store.has_token(profile_id) {
            return Ok(self.token_path(profile_id));
        }
        let Some(refresh_token) = session.usable_refresh_token(now) else {
            return Err(AppError::msg(crate::trf!("sso:login_required A sessão de \"{}\" expirou", "sso:login_required The session for \"{}\" has expired", profile.name)));
        };
        match self.provider.refresh(&profile, refresh_token).await {
            Ok(grant) => {
                self.save(&profile, Session::new(&profile, grant, Some(&session), now_secs()))?;
                self.notify(profile_id);
                Ok(self.token_path(profile_id))
            }
            Err(RefreshError::Refused(e)) => {
                if e.message().starts_with("sso:invalid_grant") {
                    // Sessão encerrada no Keycloak (logout, revogação, SSO Session Max).
                    self.forget(profile_id);
                }
                self.set_error(profile_id, e.to_string());
                self.notify(profile_id);
                Err(e)
            }
            Err(RefreshError::Failed(e)) => Err(e),
        }
    }

    /// Apaga a sessão e o token locais.
    pub fn forget(&self, profile_id: &str) {
        self.next_generation(profile_id);
        self.sessions.write().remove(profile_id);
        self.store.remove(profile_id);
    }

    /// Encerra a sessão no provedor (quando possível) e apaga os tokens locais.
    pub async fn logout(&self, profile_id: &str) -> AppResult<SsoStatus> {
        let profile = self.settings.sso_profile(profile_id)?;
        let refresh_token = self.sessions.read().get(profile_id).and_then(|s| s.refresh_token.clone());
        if let Some(token) = refresh_token {
            self.provider.logout(&profile, &token).await;
        }
        self.forget(profile_id);
        self.errors.lock().remove(profile_id);
        self.notify(profile_id);
        Ok(self.status(profile_id))
    }

    /// Laço de renovação em segundo plano.
    pub async fn keep_fresh(self: Arc<Self>) {
        loop {
            tokio::time::sleep(Duration::from_secs(30)).await;
            let ids: Vec<String> = self.sessions.read().keys().cloned().collect();
            for id in ids {
                if self.settings.sso_profile(&id).is_err() {
                    continue;
                }
                if let Err(e) = self.ensure_fresh(&id).await {
                    tracing::info!("refresh SSO {id}: {e}");
                }
            }
        }
    }

    /// Muda sempre que o token do perfil é trocado (login ou refresh).
    pub fn generation(&self, profile_id: &str) -> u64 {
        self.generation.lock().get(profile_id).copied().unwrap_or(0)
    }

    fn next_generation(&self, profile_id: &str) {
        *self.generation.lock().entry(profile_id.to_string()).or_default() += 1;
    }
}

struct Progress<'a> {
    sso: &'a SsoService,
    profile_id: &'a str,
}

impl LoginProgress for Progress<'_> {
    fn scopes_accepted(&self, scopes: &[String]) -> AppResult<()> {
        // A renovação do token usa os mesmos escopos, então o perfil guarda os aceitos.
        self.sso.settings.update(|s| {
            if let Some(p) = s.sso_profiles.iter_mut().find(|p| p.id == self.profile_id) {
                p.scopes = scopes.to_vec();
            }
        })?;
        Ok(())
    }

    fn page_ready(&self, url: &str) {
        // Se o navegador não abrir, o login continua esperando: a interface mostra o link
        // para o usuário abrir à mão (o kubelogin faz o mesmo imprimindo a URL).
        self.sso.login_urls.lock().insert(self.profile_id.to_string(), url.to_string());
        if let Err(e) = self.sso.browser.open(url) {
            tracing::warn!("não consegui abrir o navegador: {e}");
            self.sso.set_error(self.profile_id, crate::i18n::tr("O navegador não abriu sozinho. Abra o link de login à mão.", "The browser didn't open automatically. Open the login link manually.").into());
        }
        self.sso.notify(self.profile_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::application::ports::SettingsStore;
    use crate::domain::settings::Settings;
    use crate::domain::sso::{DiscoveryCheck, Grant};
    use crate::domain::stream::{LogMsg, WatchMsg};
    use async_trait::async_trait;

    struct NoDisk;
    impl SettingsStore for NoDisk {
        fn load(&self) -> Settings {
            Settings { sso_profiles: vec![SsoProfile { id: "p".into(), issuer_url: "https://kc".into(), use_id_token: false, ..Default::default() }], ..Default::default() }
        }
        fn save(&self, _: &Settings) -> AppResult<()> {
            Ok(())
        }
    }

    /// Guarda só o token vigente.
    #[derive(Default)]
    struct OneToken(Mutex<Option<String>>);
    impl SessionStore for OneToken {
        fn load_all(&self) -> Vec<Session> {
            vec![]
        }
        fn save(&self, _: &Session, bearer: &str) -> AppResult<()> {
            *self.0.lock() = Some(bearer.into());
            Ok(())
        }
        fn remove(&self, _: &str) {
            *self.0.lock() = None;
        }
        fn token_path(&self, id: &str) -> PathBuf {
            PathBuf::from(id)
        }
        fn has_token(&self, _: &str) -> bool {
            self.0.lock().is_some()
        }
    }

    fn grant(token: &str, expires_in: i64) -> Grant {
        let tokens = serde_json::from_value(serde_json::json!({"access_token": token, "refresh_token": "r", "expires_in": expires_in})).unwrap();
        Grant { issuer: "https://kc".into(), tokens, claims: Some(Default::default()) }
    }

    /// Entrega um token já vencido no login e responde à renovação como pedido.
    struct FakeProvider(fn() -> Result<Grant, RefreshError>);
    #[async_trait]
    impl IdentityProvider for FakeProvider {
        async fn login(&self, _: &SsoProfile, progress: &dyn LoginProgress, _: CancellationToken) -> AppResult<Grant> {
            progress.scopes_accepted(&["openid".into()])?;
            progress.page_ready("https://kc/login");
            Ok(grant("primeiro", 0))
        }
        async fn refresh(&self, _: &SsoProfile, _: &str) -> Result<Grant, RefreshError> {
            (self.0)()
        }
        async fn logout(&self, _: &SsoProfile, _: &str) {}
        async fn check(&self, _: &SsoProfile) -> AppResult<DiscoveryCheck> {
            unimplemented!()
        }
    }

    #[derive(Default)]
    struct Statuses(Mutex<Vec<SsoStatus>>);
    impl EventSink for Statuses {
        fn prompt(&self, _: crate::domain::prompt::PromptMsg) {}
        fn transfer(&self, _: crate::domain::files::TransferMsg) {}
        fn watch(&self, _: WatchMsg) {}
        fn logs(&self, _: LogMsg) {}
        fn terminal_data(&self, _: &str, _: &[u8]) {}
        fn terminal_exit(&self, _: &str, _: Option<String>) {}
        fn sso(&self, s: SsoStatus) {
            self.0.lock().push(s);
        }
    }

    struct NoBrowser;
    impl BrowserOpener for NoBrowser {
        fn open(&self, _: &str) -> Result<(), String> {
            Err("sem navegador".into())
        }
    }

    fn service(refresh: fn() -> Result<Grant, RefreshError>) -> (SsoService, Arc<OneToken>, Arc<Statuses>) {
        let (store, events) = (Arc::new(OneToken::default()), Arc::new(Statuses::default()));
        let settings = Arc::new(SettingsService::new(Arc::new(NoDisk)));
        (SsoService::new(settings, store.clone(), Arc::new(FakeProvider(refresh)), Arc::new(NoBrowser), events.clone()), store, events)
    }

    #[tokio::test]
    async fn login_shows_the_link_and_the_expired_token_is_renewed() {
        let (sso, store, events) = service(|| Ok(grant("segundo", 600)));
        assert!(sso.ensure_fresh("p").await.unwrap_err().message().starts_with("sso:login_required"));
        assert!(sso.login("p").await.unwrap().logged_in);
        assert_eq!(sso.settings.sso_profile("p").unwrap().scopes, ["openid"]);
        assert!(events.0.lock().iter().any(|s| s.logging_in && s.login_url.as_deref() == Some("https://kc/login") && s.error.is_some()));
        let before = sso.generation("p");
        sso.ensure_fresh("p").await.unwrap();
        assert_eq!(store.0.lock().as_deref(), Some("segundo"));
        assert!(sso.generation("p") > before);
    }

    #[tokio::test]
    async fn only_a_session_ended_by_the_provider_is_forgotten() {
        let (sso, store, _) = service(|| Err(RefreshError::Failed(AppError::msg("sem rede"))));
        sso.login("p").await.unwrap();
        assert_eq!(sso.ensure_fresh("p").await.unwrap_err().message(), "sem rede");
        assert!(store.0.lock().is_some());

        let (sso, store, _) = service(|| Err(RefreshError::Refused(AppError::msg("sso:invalid_grant expirou"))));
        sso.login("p").await.unwrap();
        assert_eq!(sso.ensure_fresh("p").await.unwrap_err().code(), "sso_login_required");
        assert!(store.0.lock().is_none() && !sso.status("p").logged_in);
    }
}
