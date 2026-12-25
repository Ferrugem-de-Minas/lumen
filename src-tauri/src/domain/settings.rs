//! Preferências do app e perfis de SSO.

use super::metrics_source::MetricsSource;
use super::ssh::SshBastion;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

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

/// Preços por mês, para a tela de custos: um núcleo, um GiB de memória e um GiB de disco.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CostPrices {
    pub currency: String,
    pub cpu: f64,
    pub memory: f64,
    pub storage: f64,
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
    /// contexto (id) -> pods e workloads no monitor de pods, como "Kind/namespace/nome".
    pub watched_pods: BTreeMap<String, Vec<String>>,
    /// Fechar a janela deixa o Lumen rodando no ícone da bandeja, como o Slack.
    pub close_to_tray: bool,
    /// lista (pods, deployments...) -> colunas escondidas no menu de colunas.
    pub hidden_columns: BTreeMap<String, Vec<String>>,
    /// contexto (id) -> servidor SSH por onde passa a conexão.
    pub context_ssh: BTreeMap<String, SshBastion>,
    /// Contextos (id) cujo plugin de login faz perguntas, mostradas numa janela.
    pub prompt_login: Vec<String>,
    /// contexto (id) -> Prometheus de onde vem o histórico de CPU e memória.
    pub context_metrics: BTreeMap<String, MetricsSource>,
    /// contexto (id) -> preços da tela de custos.
    pub context_prices: BTreeMap<String, CostPrices>,
    /// Imagem do container temporário que abre os arquivos de pods sem shell.
    pub debug_image: String,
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
            watched_pods: BTreeMap::new(),
            close_to_tray: true,
            hidden_columns: BTreeMap::new(),
            context_ssh: BTreeMap::new(),
            prompt_login: vec![],
            context_metrics: BTreeMap::new(),
            context_prices: BTreeMap::new(),
            debug_image: "docker.io/library/busybox:1.37".into(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn close_to_tray_is_on_for_old_settings_files() {
        let old: Settings = serde_json::from_str(r#"{"theme":"light"}"#).unwrap();
        assert!(old.close_to_tray);
        let off: Settings = serde_json::from_str(r#"{"closeToTray":false}"#).unwrap();
        assert!(!off.close_to_tray);
    }
}
