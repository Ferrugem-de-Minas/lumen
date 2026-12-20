use std::sync::Arc;

use super::ports::{IdentityProvider, KubeconfigStore};
use super::{ClusterService, SettingsService, SsoService};
use crate::domain::context::{kubelogin_user_yaml, AuthKind};
use crate::domain::settings::{Settings, SsoProfile};
use crate::domain::sso::{normalize_issuer, DiscoveryCheck, SsoStatus};
use crate::domain::{AppError, AppResult};

/// Perfis de SSO e a ligação deles com os contextos. Toda mudança descarta os clientes
/// que usavam a credencial antiga.
pub struct ProfileService {
    settings: Arc<SettingsService>,
    sso: Arc<SsoService>,
    clusters: Arc<ClusterService>,
    kubeconfigs: Arc<dyn KubeconfigStore>,
    provider: Arc<dyn IdentityProvider>,
}

impl ProfileService {
    pub fn new(
        settings: Arc<SettingsService>,
        sso: Arc<SsoService>,
        clusters: Arc<ClusterService>,
        kubeconfigs: Arc<dyn KubeconfigStore>,
        provider: Arc<dyn IdentityProvider>,
    ) -> Self {
        Self { settings, sso, clusters, kubeconfigs, provider }
    }

    pub async fn login(&self, profile_id: &str) -> AppResult<SsoStatus> {
        let status = self.sso.login(profile_id).await?;
        self.clusters.forget_profile(profile_id);
        Ok(status)
    }

    pub async fn logout(&self, profile_id: &str) -> AppResult<SsoStatus> {
        let status = self.sso.logout(profile_id).await?;
        self.clusters.forget_profile(profile_id);
        Ok(status)
    }

    /// Cria o perfil (sem id) ou atualiza o que já existe.
    pub fn save(&self, mut profile: SsoProfile) -> AppResult<SsoProfile> {
        profile.issuer_url = normalize_issuer(&profile.issuer_url);
        if profile.issuer_url.is_empty() || profile.client_id.trim().is_empty() {
            return Err(AppError::msg(crate::i18n::tr("Informe o issuer e o client id", "Enter the issuer and the client id")));
        }
        if profile.id.is_empty() {
            profile.id = uuid::Uuid::new_v4().to_string();
        }
        let p = profile.clone();
        self.settings.update(|s| match s.sso_profiles.iter_mut().find(|x| x.id == p.id) {
            Some(x) => *x = p,
            None => s.sso_profiles.push(p),
        })?;
        self.clusters.forget_profile(&profile.id);
        Ok(profile)
    }

    pub fn delete(&self, profile_id: &str) -> AppResult<Settings> {
        self.clusters.forget_profile(profile_id);
        self.sso.forget(profile_id);
        self.settings.update(|s| {
            s.sso_profiles.retain(|p| p.id != profile_id);
            s.context_sso.retain(|_, p| p != profile_id);
            if s.require_sso_profile.as_deref() == Some(profile_id) {
                s.require_sso_profile = None;
            }
        })
    }

    /// Testa o issuer (discovery) antes de salvar o perfil.
    pub async fn check(&self, profile: &SsoProfile) -> AppResult<DiscoveryCheck> {
        self.provider.check(profile).await
    }

    /// Cria um perfil SSO a partir de um contexto que usa kubelogin e liga o contexto a ele.
    pub fn import_kubelogin(&self, context_id: &str) -> AppResult<SsoProfile> {
        let settings = self.settings.get();
        let info = self.kubeconfigs.find(&settings, context_id)?;
        let AuthKind::Exec { kubelogin: Some(k), .. } = info.auth else {
            return Err(AppError::msg(crate::i18n::tr("Este contexto não usa kubelogin (oidc-login)", "This context doesn't use kubelogin (oidc-login)")));
        };
        let issuer = normalize_issuer(&k.issuer_url);
        let existing = settings.sso_profiles.iter().find(|p| p.issuer_url == issuer && p.client_id == k.client_id).cloned();
        let profile = match existing {
            Some(p) => p,
            None => {
                // Só o que o kubelogin pede: o cliente pode recusar qualquer escopo a mais.
                let mut scopes = vec!["openid".to_string()];
                for s in &k.extra_scopes {
                    if !scopes.contains(s) {
                        scopes.push(s.clone());
                    }
                }
                let realm = issuer.rsplit("/realms/").next().filter(|_| issuer.contains("/realms/")).unwrap_or("OIDC");
                SsoProfile {
                    id: uuid::Uuid::new_v4().to_string(),
                    name: format!("Keycloak · {realm}"),
                    issuer_url: issuer,
                    client_id: k.client_id.clone(),
                    client_secret: k.client_secret.clone(),
                    scopes,
                    redirect_port: k.listen_port.unwrap_or(8000),
                    ..Default::default()
                }
            }
        };
        let p = profile.clone();
        self.settings.update(|s| {
            if !s.sso_profiles.iter().any(|x| x.id == p.id) {
                s.sso_profiles.push(p.clone());
            }
            s.context_sso.insert(context_id.to_string(), p.id.clone());
        })?;
        self.clusters.forget(context_id);
        Ok(profile)
    }

    /// Trecho de kubeconfig para usar o mesmo login fora do app.
    pub fn kubelogin_snippet(&self, profile_id: &str) -> AppResult<String> {
        let p = self.settings.sso_profile(profile_id)?;
        Ok(kubelogin_user_yaml(&p.issuer_url, &p.client_id, p.client_secret.as_deref(), &p.scopes, p.redirect_port))
    }
}
