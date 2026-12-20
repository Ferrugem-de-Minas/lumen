//! Conexões com clusters: cria clientes kube-rs por contexto, injeta o token do
//! SSO quando o contexto está ligado a um perfil, e aplica o mesmo backoff que o
//! Freelens usa para plugins exec (para não abrir uma aba de login a cada 30s).

use crate::error::{AppError, AppResult};
use crate::kubeconfig::{self, AuthKind, ContextInfo};
use crate::settings::SettingsStore;
use crate::sso::SsoManager;
use crate::util::now_secs;
use kube::config::{KubeConfigOptions, Kubeconfig};
use kube::{Client, Config};
use parking_lot::Mutex;
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

/// Portado de freelens (cluster-connection.injectable.ts, MIT): depois de 3 falhas
/// de autenticação seguidas, as tentativas automáticas param até o usuário reconectar.
const MAX_AUTO_AUTH_RETRIES: u32 = 3;
const AUTH_BACKOFF_SECS: [i64; 2] = [60, 300];

#[derive(Clone)]
struct Cached {
    client: Client,
    namespace: String,
    /// Geração do token SSO usada para montar o cliente (None = sem SSO).
    sso_gen: Option<u64>,
}

#[derive(Default, Clone)]
struct AuthBackoff {
    failures: u32,
    next_allowed_at: i64,
}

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

pub struct ClusterManager {
    settings: Arc<SettingsStore>,
    sso: Arc<SsoManager>,
    cache: Mutex<HashMap<String, Cached>>,
    backoff: Mutex<HashMap<String, AuthBackoff>>,
    pub temp_dir: PathBuf,
}

fn is_credential_plugin_error(msg: &str) -> bool {
    let m = msg.to_lowercase();
    ["getting credentials", "exec plugin", "credential plugin", "exec:", "auth exec"].iter().any(|p| m.contains(p))
}

impl ClusterManager {
    pub fn new(settings: Arc<SettingsStore>, sso: Arc<SsoManager>, temp_dir: PathBuf) -> Self {
        Self { settings, sso, cache: Default::default(), backoff: Default::default(), temp_dir }
    }

    pub fn contexts(&self) -> Vec<ContextInfo> {
        kubeconfig::list_contexts(&self.settings.get())
    }

    /// Kubeconfig do contexto, já com o usuário trocado pelo token do SSO se for o caso.
    pub async fn effective_kubeconfig(&self, id: &str) -> AppResult<(Kubeconfig, ContextInfo, Option<PathBuf>)> {
        let settings = self.settings.get();
        let (kc, info) = kubeconfig::find_context(&settings, id)?;
        if let Some(err) = &info.error {
            return Err(AppError::msg(err.clone()));
        }
        let token_file = match settings.context_sso.get(id) {
            Some(profile) => Some(self.sso.ensure_fresh(profile).await?),
            None => None,
        };
        let single = kubeconfig::single_context(&kc, &info.name, token_file.as_deref())?;
        Ok((single, info, token_file))
    }

    /// Escreve um kubeconfig temporário (0600) só com esse contexto, para kubectl/helm.
    pub async fn temp_kubeconfig(&self, id: &str) -> AppResult<(PathBuf, ContextInfo)> {
        let (kc, info, _) = self.effective_kubeconfig(id).await?;
        let p = kubeconfig::write_temp_kubeconfig(&self.temp_dir, id, &kc)?;
        Ok((p, info))
    }

    pub async fn client(&self, id: &str) -> AppResult<Client> {
        Ok(self.client_and_ns(id).await?.0)
    }

    pub async fn client_and_ns(&self, id: &str) -> AppResult<(Client, String)> {
        // Contextos com SSO: confirma (e renova) o token antes de usar o cliente em cache.
        // Se o token mudou, recria o cliente para não esperar o kube-rs reler o arquivo.
        let sso_gen = match self.settings.get().context_sso.get(id) {
            Some(profile) => {
                self.sso.ensure_fresh(profile).await?;
                Some(self.sso.generation(profile))
            }
            None => None,
        };
        if let Some(c) = self.cache.lock().get(id).cloned() {
            if c.sso_gen == sso_gen {
                return Ok((c.client, c.namespace));
            }
        }
        let (kc, info, _) = self.effective_kubeconfig(id).await?;
        let opts = KubeConfigOptions { context: Some(info.name.clone()), ..Default::default() };
        let mut cfg = Config::from_custom_kubeconfig(kc, &opts)
            .await
            .map_err(|e| AppError::msg(crate::trf!("kubeconfig de '{}': {e}", "kubeconfig for '{}': {e}", info.name)))?;
        cfg.connect_timeout = Some(Duration::from_secs(15));
        cfg.read_timeout = None; // watches e logs ficam abertos
        cfg.headers.push((
            http::header::USER_AGENT,
            http::HeaderValue::from_static(concat!("lumen/", env!("CARGO_PKG_VERSION"))),
        ));
        let ns = cfg.default_namespace.clone();
        let client = Client::try_from(cfg)?;
        self.cache.lock().insert(id.to_string(), Cached { client: client.clone(), namespace: ns.clone(), sso_gen });
        Ok((client, ns))
    }

    pub fn drop_client(&self, id: &str) {
        self.cache.lock().remove(id);
    }

    /// Descarta clientes ligados a um perfil SSO (após novo login ou logout).
    pub fn drop_clients_for_profile(&self, profile_id: &str) {
        let s = self.settings.get();
        let mut c = self.cache.lock();
        for (ctx, p) in s.context_sso.iter() {
            if p == profile_id {
                c.remove(ctx);
            }
        }
    }

    pub async fn connect(&self, id: &str, manual: bool) -> ClusterStatus {
        let mut st = ClusterStatus {
            id: id.to_string(),
            status: "offline".into(),
            version: None,
            platform: None,
            message: None,
            default_namespace: None,
        };
        let now = now_secs();
        if manual {
            self.backoff.lock().remove(id);
        } else {
            let b = self.backoff.lock().get(id).cloned().unwrap_or_default();
            if b.failures >= MAX_AUTO_AUTH_RETRIES || now < b.next_allowed_at {
                st.status = "blocked".into();
                st.message = Some(crate::i18n::tr("Tentativas automáticas pausadas após falhas de login. Clique em Conectar.", "Automatic attempts paused after login failures. Click Connect.").into());
                return st;
            }
        }
        let settings = self.settings.get();
        let exec_cmd = kubeconfig::find_context(&settings, id).ok().and_then(|(_, i)| match i.auth {
            AuthKind::Exec { command, .. } => Some(command),
            _ => None,
        });
        let uses_exec = exec_cmd.is_some();
        // Um plugin exec interativo (kubelogin) pode esperar o login no navegador.
        let timeout = if uses_exec { Duration::from_secs(180) } else { Duration::from_secs(25) };
        let result = async {
            let (client, ns) = self.client_and_ns(id).await?;
            let v = tokio::time::timeout(timeout, client.apiserver_version())
                .await
                .map_err(|_| AppError::msg(if uses_exec {
                    crate::i18n::tr("Tempo esgotado: o plugin de credenciais pode estar esperando um login interativo", "Timed out: the credential plugin may be waiting for an interactive login")
                } else {
                    crate::i18n::tr("Tempo esgotado ao conectar", "Timed out while connecting")
                }))??;
            Ok::<_, AppError>((v, ns))
        }
        .await;
        match result {
            Ok((v, ns)) => {
                self.backoff.lock().remove(id);
                st.status = "connected".into();
                st.version = Some(v.git_version);
                st.platform = Some(v.platform);
                st.default_namespace = Some(ns);
            }
            Err(e) => {
                let code = e.code();
                let mut msg = crate::error::message_of(&e);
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
                    let mut g = self.backoff.lock();
                    let b = g.entry(id.to_string()).or_default();
                    b.failures += 1;
                    let wait = AUTH_BACKOFF_SECS[(b.failures as usize - 1).min(AUTH_BACKOFF_SECS.len() - 1)];
                    b.next_allowed_at = now + wait;
                }
                // Cliente pode ter credenciais velhas; recria na próxima tentativa.
                self.drop_client(id);
                st.message = Some(msg);
            }
        }
        st
    }
}
