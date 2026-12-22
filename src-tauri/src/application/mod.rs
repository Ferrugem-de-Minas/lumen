//! Camada de aplicação: casos de uso que orquestram o domínio através de *ports*
//! (traits). As implementações (kube-rs, OIDC, helm, arquivos) ficam em `infrastructure`.

pub mod cluster_service;
pub mod context_service;
pub mod forward_service;
pub mod helm_service;
pub mod history_service;
pub mod login_service;
pub mod ports;
pub mod profile_service;
pub mod prompt_service;
pub mod settings_service;
pub mod sso_service;
pub mod stream_service;
pub mod terminal_service;
pub mod terminal_sessions;
pub mod transfer_service;
pub mod tunnel_service;

pub use cluster_service::ClusterService;
pub use context_service::ContextService;
pub use forward_service::ForwardService;
pub use helm_service::HelmService;
pub use history_service::HistoryService;
pub use login_service::LoginService;
pub use profile_service::ProfileService;
pub use prompt_service::PromptService;
pub use settings_service::SettingsService;
pub use sso_service::SsoService;
pub use stream_service::StreamService;
pub use terminal_service::TerminalService;
pub use terminal_sessions::TerminalSessions;
pub use transfer_service::TransferService;
pub use tunnel_service::TunnelService;

/// No lugar do nome de uma janela: o aviso vai para todas.
pub const ALL_WINDOWS: &str = "*";

/// Id de algo que manda avisos à interface. Começa pela janela que pediu, e só ela recebe.
pub fn stream_id(window: &str) -> String {
    format!("{window}/{}", uuid::Uuid::new_v4())
}

/// A janela dona de um id, ou `None` se o aviso é para todas.
pub fn window_of(id: &str) -> Option<&str> {
    id.split_once('/').map(|(w, _)| w).filter(|w| *w != ALL_WINDOWS)
}

fn now_secs() -> i64 {
    chrono::Utc::now().timestamp()
}
