//! Encaminhamento de portas.

use serde::Serialize;

/// Para onde vão as conexões: um pod ou um Service.
#[derive(Debug, Clone)]
pub struct ForwardTarget {
    pub namespace: String,
    pub kind: String,
    pub name: String,
    pub port: u16,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardInfo {
    pub id: String,
    pub context: String,
    pub namespace: String,
    pub kind: String,
    pub name: String,
    pub remote_port: u16,
    pub local_port: u16,
    pub url: String,
    pub connections: u64,
    pub last_error: Option<String>,
}
