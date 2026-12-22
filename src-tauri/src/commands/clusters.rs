use std::collections::BTreeMap;

use super::S;
use crate::domain::cluster::ClusterStatus;
use crate::domain::metrics::{Overview, Usage};
use crate::domain::metrics_source::{HistoryTarget, MetricsSource, Series};
use crate::domain::resource::DiscoveredResource;
use crate::domain::AppResult;

#[tauri::command]
pub async fn cluster_connect(st: S<'_>, id: String, manual: bool) -> AppResult<ClusterStatus> {
    Ok(st.clusters.connect(&id, manual).await)
}

#[tauri::command]
pub fn cluster_disconnect(st: S, app: tauri::AppHandle, id: String) {
    use tauri::Emitter;
    st.streams.stop_context(&id);
    st.clusters.disconnect(&id);
    let _ = app.emit("lumen://disconnected", &id);
}

#[tauri::command]
pub async fn cluster_api_resources(st: S<'_>, id: String) -> AppResult<Vec<DiscoveredResource>> {
    st.clusters.api(&id).await?.api_resources().await
}

#[tauri::command]
pub async fn cluster_namespaces(st: S<'_>, id: String) -> AppResult<Vec<String>> {
    let c = st.clusters.open(&id).await?;
    c.api.namespaces(&c.default_namespace).await
}

#[tauri::command]
pub async fn cluster_overview(st: S<'_>, id: String) -> AppResult<Overview> {
    st.clusters.api(&id).await?.overview().await
}

#[tauri::command]
pub async fn metrics_nodes(st: S<'_>, id: String) -> AppResult<BTreeMap<String, Usage>> {
    st.clusters.api(&id).await?.node_usage().await
}

#[tauri::command]
pub async fn metrics_pods(st: S<'_>, id: String, namespace: Option<String>) -> AppResult<BTreeMap<String, Usage>> {
    st.clusters.api(&id).await?.pod_usage(namespace.as_deref()).await
}

#[tauri::command]
pub async fn metrics_history(st: S<'_>, id: String, target: HistoryTarget, range_secs: i64) -> AppResult<Vec<Series>> {
    st.history.range(&id, &target, range_secs.clamp(300, 31 * 86400)).await
}

#[tauri::command]
pub async fn metrics_check(st: S<'_>, id: String, source: MetricsSource) -> AppResult<usize> {
    st.history.check(&id, &source).await
}
