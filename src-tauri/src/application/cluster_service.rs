use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;

use super::ports::{ClusterApi, ClusterConnector, Connection, KubeconfigStore};
use super::{now_secs, SettingsService, SsoService};
use crate::domain::cluster::{is_credential_plugin_error, AuthBackoff, ClusterStatus};
use crate::domain::context::{AuthKind, ContextInfo};
use crate::domain::settings::Settings;
use crate::domain::{AppError, AppResult};

struct Cached {
    connected: Connection,
    /// Geração do token SSO usada para montar o cliente (None = sem SSO).
    sso_gen: Option<u64>,
}

/// Conexões com clusters: um cliente por contexto, com o token do SSO quando o contexto
/// está ligado a um perfil, e o mesmo backoff que o Freelens usa para plugins exec
/// (para não abrir uma aba de login a cada 30s).
pub struct ClusterService {
    settings: Arc<SettingsService>,
    sso: Arc<SsoService>,
    kubeconfigs: Arc<dyn KubeconfigStore>,
    connector: Arc<dyn ClusterConnector>,
    cache: Mutex<HashMap<String, Cached>>,
    backoff: Mutex<HashMap<String, AuthBackoff>>,
}

impl ClusterService {
    pub fn new(settings: Arc<SettingsService>, sso: Arc<SsoService>, kubeconfigs: Arc<dyn KubeconfigStore>, connector: Arc<dyn ClusterConnector>) -> Self {
        Self { settings, sso, kubeconfigs, connector, cache: Default::default(), backoff: Default::default() }
    }

    /// Confere o contexto e renova o token do SSO, se for o caso.
    async fn prepare(&self, id: &str) -> AppResult<(Settings, ContextInfo, Option<PathBuf>)> {
        let settings = self.settings.get();
        let info = self.kubeconfigs.find(&settings, id)?;
        if let Some(err) = &info.error {
            return Err(AppError::msg(err.clone()));
        }
        let token_file = match settings.context_sso.get(id) {
            Some(profile) => Some(self.sso.ensure_fresh(profile).await?),
            None => None,
        };
        Ok((settings, info, token_file))
    }

    /// Kubeconfig temporário só com esse contexto, para kubectl e helm, e o nome do contexto.
    pub async fn temp_kubeconfig(&self, id: &str) -> AppResult<(PathBuf, String)> {
        let (settings, info, token_file) = self.prepare(id).await?;
        Ok((self.kubeconfigs.write_single(&settings, id, token_file.as_deref())?, info.name))
    }

    pub async fn api(&self, id: &str) -> AppResult<Arc<dyn ClusterApi>> {
        Ok(self.open(id).await?.api)
    }

    pub async fn open(&self, id: &str) -> AppResult<Connection> {
        // Contextos com SSO: confirma (e renova) o token antes de usar o cliente em cache.
        // Se o token mudou, recria o cliente para não esperar o kube-rs reler o arquivo.
        let sso_gen = match self.settings.get().context_sso.get(id) {
            Some(profile) => {
                self.sso.ensure_fresh(profile).await?;
                Some(self.sso.generation(profile))
            }
            None => None,
        };
        if let Some(c) = self.cache.lock().get(id) {
            if c.sso_gen == sso_gen {
                return Ok(c.connected.clone());
            }
        }
        let (settings, _, token_file) = self.prepare(id).await?;
        let connected = self.connector.connect(&settings, id, token_file.as_deref()).await?;
        self.cache.lock().insert(id.to_string(), Cached { connected: connected.clone(), sso_gen });
        Ok(connected)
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

    /// Salva as preferências e descarta os clientes cuja ligação com o SSO mudou.
    pub fn save_settings(&self, settings: Settings) -> AppResult<Settings> {
        let before = self.settings.get();
        let after = self.settings.update(|s| *s = settings)?;
        for context in before.context_sso.keys().chain(after.context_sso.keys()) {
            if before.context_sso.get(context) != after.context_sso.get(context) {
                self.forget(context);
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
            let Connection { api, default_namespace } = self.open(id).await?;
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
                let auth_fail = matches!(code, "unauthorized" | "auth" | "forbidden") || is_credential_plugin_error(&msg)
                    || (uses_exec && msg.contains(crate::i18n::tr("Tempo esgotado", "Timed out")));
                st.status = if code == "sso_login_required" {
                    "sso_login_required".into()
                } else if auth_fail {
                    "auth_failed".into()
                } else {
                    "offline".into()
                };
                if auth_fail {
                    self.backoff.lock().entry(id.to_string()).or_default().failed(now);
                }
                // Cliente pode ter credenciais velhas; recria na próxima tentativa.
                self.forget(id);
                st.message = Some(msg);
            }
        }
        st
    }
}
