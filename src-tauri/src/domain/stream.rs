//! Mensagens dos watches e dos logs, enviadas em lotes à interface.

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Clone)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum WatchMsg {
    /// Pedaço da lista inicial. O frontend só troca a lista ao receber `ResetDone`.
    ResetChunk { id: String, first: bool, items: Vec<Value> },
    ResetDone { id: String },
    Batch { id: String, upserts: Vec<Value>, deletes: Vec<Value> },
    Error { id: String, message: String, code: String },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogOptions {
    pub container: Option<String>,
    pub tail_lines: Option<i64>,
    pub previous: bool,
    pub timestamps: bool,
    pub since_seconds: Option<i64>,
    pub follow: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LogMsg {
    pub id: String,
    pub lines: Vec<String>,
    /// Só nos logs de um workload: de quem é cada linha e quando ela foi escrita.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub origin: Option<LogOrigin>,
    pub done: bool,
    pub error: Option<String>,
}

/// Logs de vários pods misturados. `from` e `at` têm um item por linha.
#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct LogOrigin {
    /// Posição em `sources`.
    pub from: Vec<usize>,
    /// Milissegundos desde 1970.
    pub at: Vec<f64>,
    /// "pod/container" de cada origem vista até agora.
    pub sources: Vec<String>,
    /// Pods que existem agora.
    pub live: usize,
}

/// Deployment, StatefulSet, DaemonSet, ReplicaSet ou Job.
#[derive(Debug, Clone, Deserialize)]
pub struct WorkloadRef {
    pub namespace: String,
    pub kind: String,
    pub name: String,
}
