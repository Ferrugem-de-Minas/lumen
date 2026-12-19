//! Preferências persistidas do app (arquivo JSON no diretório de configuração).

use crate::util::write_private;
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SsoProfile {
    pub id: String,
    /// Nome mostrado na interface, ex.: "Keycloak corporativo".
    pub name: String,
    /// URL do issuer OIDC. No Keycloak: https://HOST/realms/REALM
    pub issuer_url: String,
    pub client_id: String,
    /// Opcional: só para clientes "confidential" no Keycloak.
    pub client_secret: Option<String>,
    pub scopes: Vec<String>,
    /// Porta do callback em localhost. 8000 é a mesma do kubelogin, então um
    /// cliente Keycloak já configurado para o kubelogin funciona sem mudança.
    pub redirect_port: u16,
    /// Arquivo de CA extra (Keycloak com certificado interno).
    pub ca_file: Option<String>,
    /// Usa o id_token (padrão para o apiserver com --oidc-*). Desligado, usa o access_token.
    pub use_id_token: bool,
    /// Parâmetros extras na URL de autorização (ex.: kc_idp_hint, prompt).
    pub extra_auth_params: BTreeMap<String, String>,
}

impl Default for SsoProfile {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: "Keycloak".into(),
            issuer_url: String::new(),
            client_id: "kubernetes".into(),
            client_secret: None,
            scopes: vec!["openid".into(), "profile".into(), "email".into(), "offline_access".into()],
            redirect_port: 8000,
            ca_file: None,
            use_id_token: true,
            extra_auth_params: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// Arquivos ou pastas de kubeconfig adicionados pelo usuário (além de KUBECONFIG e ~/.kube/config).
    pub kubeconfig_paths: Vec<String>,
    pub sso_profiles: Vec<SsoProfile>,
    /// contexto (id) -> perfil SSO (id). Quando ligado, o app autentica o contexto com o token do SSO.
    pub context_sso: BTreeMap<String, String>,
    /// Perfil SSO exigido ao abrir o app (tela de login), se houver.
    pub require_sso_profile: Option<String>,
    pub pinned_contexts: Vec<String>,
    pub context_alias: BTreeMap<String, String>,
    pub context_color: BTreeMap<String, String>,
    pub theme: String,
    pub node_shell_image: String,
    pub terminal_font_size: u16,
    pub log_tail_lines: i64,
    pub kubectl_path: Option<String>,
    pub helm_path: Option<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            kubeconfig_paths: vec![],
            sso_profiles: vec![],
            context_sso: BTreeMap::new(),
            require_sso_profile: None,
            pinned_contexts: vec![],
            context_alias: BTreeMap::new(),
            context_color: BTreeMap::new(),
            theme: "dark".into(),
            node_shell_image: "docker.io/library/alpine:3.20".into(),
            terminal_font_size: 13,
            log_tail_lines: 500,
            kubectl_path: None,
            helm_path: None,
        }
    }
}

pub struct SettingsStore {
    path: PathBuf,
    inner: RwLock<Settings>,
}

impl SettingsStore {
    pub fn load(dir: PathBuf) -> Self {
        let path = dir.join("settings.json");
        let inner = std::fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        Self { path, inner: RwLock::new(inner) }
    }

    pub fn get(&self) -> Settings {
        self.inner.read().clone()
    }

    pub fn update<F: FnOnce(&mut Settings)>(&self, f: F) -> std::io::Result<Settings> {
        let mut g = self.inner.write();
        f(&mut g);
        // 0600: o arquivo pode ter client_secret de clientes confidential.
        write_private(&self.path, serde_json::to_string_pretty(&*g)?.as_bytes())?;
        Ok(g.clone())
    }
}
