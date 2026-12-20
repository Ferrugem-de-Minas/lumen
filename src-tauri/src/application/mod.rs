//! Camada de aplicação: casos de uso que orquestram o domínio através de *ports*
//! (traits). As implementações (kube-rs, OIDC, helm, arquivos) ficam em `infrastructure`.

pub mod cluster_service;
pub mod context_service;
pub mod forward_service;
pub mod helm_service;
pub mod ports;
pub mod profile_service;
pub mod settings_service;
pub mod sso_service;
pub mod stream_service;
pub mod terminal_service;

pub use cluster_service::ClusterService;
pub use context_service::ContextService;
pub use forward_service::ForwardService;
pub use helm_service::HelmService;
pub use profile_service::ProfileService;
pub use settings_service::SettingsService;
pub use sso_service::SsoService;
pub use stream_service::StreamService;
pub use terminal_service::TerminalService;

fn now_secs() -> i64 {
    chrono::Utc::now().timestamp()
}
