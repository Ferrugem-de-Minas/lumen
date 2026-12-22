//! Infraestrutura: implementações concretas dos contratos em `application::ports`.

mod errors;
pub mod credential_plugin;
pub mod helm_cli;
pub mod kube;
pub mod kubeconfig;
pub mod local_shell;
pub mod mem;
pub mod oidc;
pub mod persistence;
pub mod prometheus;
mod pty;
pub mod shell_env;
pub mod ssh_cli;
