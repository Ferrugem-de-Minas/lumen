use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;

use super::ports::{Access, ClusterApi, ClusterConnector, Connection, KubeconfigStore};
use super::{now_secs, LoginService, SettingsService, SsoService, TunnelService};
use crate::domain::cluster::{is_credential_plugin_error, AuthBackoff, ClusterStatus};
use crate::domain::context::{AuthKind, ContextInfo};
use crate::domain::settings::Settings;
use crate::domain::{AppError, AppResult};

struct Cached {
    connected: Connection,
    stamp: Stamp,
}

/// O que foi usado para montar o cliente. Se mudar, ele é montado de novo, em vez de
/// esperar o kube-rs reler o arquivo do token.
#[derive(Clone, PartialEq, Default)]
struct Stamp {
    /// Geração do token (None = credencial do kubeconfig).
    token: Option<u64>,
    proxy: Option<String>,
}

/// Conexões com clusters: um cliente por contexto, com o token do SSO quando o contexto
/// está ligado a um perfil, e o mesmo backoff que o Freelens usa para plugins exec
/// (para não abrir uma aba de login a cada 30s).
pub struct ClusterService {
    settings: Arc<SettingsService>,
    sso: Arc<SsoService>,
    kubeconfigs: Arc<dyn KubeconfigStore>,
    connector: Arc<dyn ClusterConnector>,
    logins: Arc<LoginService>,
    tunnels: Arc<TunnelService>,
    cache: Mutex<HashMap<String, Cached>>,
    backoff: Mutex<HashMap<String, AuthBackoff>>,
}

impl ClusterService {
    pub fn new(
        settings: Arc<SettingsService>,
        sso: Arc<SsoService>,
        kubeconfigs: Arc<dyn KubeconfigStore>,
        connector: Arc<dyn ClusterConnector>,
        logins: Arc<LoginService>,
        tunnels: Arc<TunnelService>,
    ) -> Self {
        Self { settings, sso, kubeconfigs, connector, logins, tunnels, cache: Default::default(), backoff: Default::default() }
    }

    /// Deixa pronto o que o contexto precisa: túnel SSH e token. `interactive` diz se há
    /// alguém esperando, para responder a uma senha ou código.
    async fn access(&self, settings: &Settings, id: &str, interactive: bool) -> AppResult<(Access, Stamp)> {
        let mut access = Access::default();
        let mut stamp = Stamp::default();
        if let Some(bastion) = settings.context_ssh.get(id) {
            access.proxy_url = Some(self.tunnels.ensure(id, bastion, interactive).await?);
            stamp.proxy = access.proxy_url.clone();
        }
        if let Some(profile) = settings.context_sso.get(id) {
            access.token_file = Some(self.sso.ensure_fresh(profile).await?);
            stamp.token = Some(self.sso.generation(profile));
        } else if settings.prompt_login.iter().any(|c| c == id) {
            let info = self.find(settings, id)?;
            if let AuthKind::Exec { plugin, .. } = &info.auth {
                let (login, generation) = self.logins.ensure(settings, id, plugin, interactive).await?;
                access.token_file = login.token_file;
                access.certificate = login.certificate;
                stamp.token = Some(generation);
            }
        }
        Ok((access, stamp))
    }

    fn find(&self, settings: &Settings, id: &str) -> AppResult<ContextInfo> {
        let info = self.kubeconfigs.find(settings, id)?;
        match &info.error {
            Some(err) => Err(AppError::msg(err.clone())),
            None => Ok(info),
        }
    }

    /// Kubeconfig temporário só com esse contexto, para kubectl e helm, e o nome do contexto.
    pub async fn temp_kubeconfig(&self, id: &str) -> AppResult<(PathBuf, String)> {
        let settings = self.settings.get();
        let info = self.find(&settings, id)?;
        let (access, _) = self.access(&settings, id, false).await?;
        Ok((self.kubeconfigs.write_single(&settings, id, &access)?, info.name))
    }

    pub async fn api(&self, id: &str) -> AppResult<Arc<dyn ClusterApi>> {
        Ok(self.open(id).await?.api)
    }

    pub async fn open(&self, id: &str) -> AppResult<Connection> {
        self.open_asking(id, false).await
    }

    async fn open_asking(&self, id: &str, interactive: bool) -> AppResult<Connection> {
        let settings = self.settings.get();
        let (access, stamp) = self.access(&settings, id, interactive).await?;
        if let Some(c) = self.cache.lock().get(id) {
            if c.stamp == stamp {
                return Ok(c.connected.clone());
            }
        }
        self.find(&settings, id)?;
        let connected = self.connector.connect(&settings, id, &access).await?;
        self.cache.lock().insert(id.to_string(), Cached { connected: connected.clone(), stamp });
        Ok(connected)
    }

    /// Desconecta: descarta o cliente e fecha o túnel, se nenhum outro cluster passa por ele.
    pub fn disconnect(&self, id: &str) {
        self.forget(id);
        self.close_unused_tunnel(&self.settings.get(), id);
    }

    fn close_unused_tunnel(&self, settings: &Settings, id: &str) {
        let Some(bastion) = settings.context_ssh.get(id) else { return };
        let cache = self.cache.lock();
        if !settings.context_ssh.iter().any(|(c, b)| c != id && b == bastion && cache.contains_key(c)) {
            self.tunnels.close(bastion);
        }
    }

    /// Descarta o cliente em cache; o próximo uso monta outro.
    pub fn forget(&self, id: &str) {
        self.cache.lock().remove(id);
    }

    /// Descarta clientes ligados a um perfil SSO (após novo login ou logout).
    pub fn forget_profile(&self, profile_id: &str) {
        let settings = self.settings.get();
        let mut cache = self.cache.lock();
        for (context, _) in settings.context_sso.iter().filter(|(_, p)| *p == profile_id) {
            cache.remove(context);
        }
    }

    /// Salva as preferências e descarta os clientes cujo caminho até o cluster mudou.
    pub fn save_settings(&self, settings: Settings) -> AppResult<Settings> {
        let before = self.settings.get();
        let after = self.settings.update(|s| *s = settings)?;
        for context in before.context_sso.keys().chain(after.context_sso.keys()) {
            if before.context_sso.get(context) != after.context_sso.get(context) {
                self.forget(context);
            }
        }
        for context in before.prompt_login.iter().chain(&after.prompt_login) {
            if before.prompt_login.contains(context) != after.prompt_login.contains(context) {
                self.forget(context);
                self.logins.forget(context);
            }
        }
        for context in before.context_ssh.keys().chain(after.context_ssh.keys()) {
            if before.context_ssh.get(context) != after.context_ssh.get(context) {
                self.forget(context);
                self.close_unused_tunnel(&before, context);
            }
        }
        Ok(after)
    }

    pub async fn connect(&self, id: &str, manual: bool) -> ClusterStatus {
        let mut st = ClusterStatus::offline(id);
        let now = now_secs();
        if manual {
            self.backoff.lock().remove(id);
        } else {
            let b = self.backoff.lock().get(id).cloned().unwrap_or_default();
            if b.blocks(now) {
                st.status = "blocked".into();
                st.message = Some(crate::i18n::tr("Tentativas automáticas pausadas após falhas de login. Clique em Conectar.", "Automatic attempts paused after login failures. Click Connect.").into());
                return st;
            }
        }
        let exec_cmd = self.kubeconfigs.find(&self.settings.get(), id).ok().and_then(|i| match i.auth {
            AuthKind::Exec { command, .. } => Some(command),
            _ => None,
        });
        let uses_exec = exec_cmd.is_some();
        // Um plugin exec interativo (kubelogin) pode esperar o login no navegador.
        let timeout = if uses_exec { Duration::from_secs(180) } else { Duration::from_secs(25) };
        let result = async {
            let Connection { api, default_namespace } = self.open_asking(id, manual).await?;
            let v = tokio::time::timeout(timeout, api.version())
                .await
                .map_err(|_| AppError::msg(if uses_exec {
                    crate::i18n::tr("Tempo esgotado: o plugin de credenciais pode estar esperando um login interativo", "Timed out: the credential plugin may be waiting for an interactive login")
                } else {
                    crate::i18n::tr("Tempo esgotado ao conectar", "Timed out while connecting")
                }))??;
            Ok::<_, AppError>((v, default_namespace))
        }
        .await;
        match result {
            Ok((v, ns)) => {
                self.backoff.lock().remove(id);
                st.status = "connected".into();
                st.version = Some(v.version);
                st.platform = Some(v.platform);
                st.default_namespace = Some(ns);
            }
            Err(e) => {
                let code = e.code();
                let mut msg = e.to_string();
                if let Some(cmd) = exec_cmd.as_ref().filter(|_| msg.contains("No such file") || msg.contains("cannot find the file")) {
                    msg = crate::trf!(
                        "O plugin de credenciais '{cmd}' não foi encontrado. Instale-o ou ajuste o PATH (o Lumen lê o PATH do seu shell de login). Detalhe: {msg}", "The credential plugin '{cmd}' was not found. Install it or adjust the PATH (Lumen reads the PATH from your login shell). Details: {msg}"
                    );
                }
                let auth_fail = matches!(code, "unauthorized" | "auth" | "forbidden" | "prompt_required") || is_credential_plugin_error(&msg)
                    || (uses_exec && msg.contains(crate::i18n::tr("Tempo esgotado", "Timed out")));
                st.status = if code == "sso_login_required" {
                    "sso_login_required".into()
                } else if auth_fail {
                    "auth_failed".into()
                } else {
                    "offline".into()
                };
                // Um login à espera da pessoa não insiste sozinho, então não precisa de pausa.
                if auth_fail && code != "prompt_required" {
                    self.backoff.lock().entry(id.to_string()).or_default().failed(now);
                }
                // Cliente pode ter credenciais velhas; recria na próxima tentativa.
                self.forget(id);
                if matches!(code, "unauthorized" | "auth") {
                    self.logins.forget(id);
                }
                st.message = Some(msg);
            }
        }
        st
    }
}
