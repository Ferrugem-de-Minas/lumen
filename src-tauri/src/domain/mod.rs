//! Domínio: tipos e regras puras. Não conhece o Tauri, a rede, o disco nem o Kubernetes.

pub mod cluster;
pub mod context;
pub mod error;
pub mod forward;
pub mod metrics;
pub mod resource;
pub mod settings;
pub mod sso;
pub mod stream;

pub use error::{AppError, AppResult};
