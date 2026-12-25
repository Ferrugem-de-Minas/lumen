use serde_json::Value;

use super::S;
use crate::domain::resource::{ApplyResult, DrainReport, ResourceRef};
use crate::domain::AppResult;

#[tauri::command]
pub async fn res_list(st: S<'_>, id: String, res: ResourceRef, namespace: Option<String>, selector: Option<String>) -> AppResult<Vec<Value>> {
    st.clusters.api(&id).await?.list(&res, namespace.as_deref(), selector.as_deref()).await
}

#[tauri::command]
pub async fn res_get(st: S<'_>, id: String, res: ResourceRef, namespace: Option<String>, name: String) -> AppResult<Value> {
    st.clusters.api(&id).await?.get(&res, namespace.as_deref(), &name).await
}

#[tauri::command]
pub async fn res_yaml(st: S<'_>, id: String, res: ResourceRef, namespace: Option<String>, name: String) -> AppResult<String> {
    st.clusters.api(&id).await?.get_yaml(&res, namespace.as_deref(), &name).await
}

#[tauri::command]
pub async fn res_replace_yaml(st: S<'_>, id: String, res: ResourceRef, namespace: Option<String>, name: String, yaml: String) -> AppResult<Value> {
    st.clusters.api(&id).await?.replace_yaml(&res, namespace.as_deref(), &name, &yaml).await
}

#[tauri::command]
pub async fn res_apply_yaml(st: S<'_>, id: String, yaml: String, namespace: Option<String>, dry_run: Option<bool>) -> AppResult<Vec<ApplyResult>> {
    let c = st.clusters.open(&id).await?;
    c.api.apply_yaml(&yaml, namespace.as_deref().filter(|n| !n.is_empty()).unwrap_or(&c.default_namespace), dry_run.unwrap_or(false)).await
}

#[tauri::command]
pub async fn res_patch(st: S<'_>, id: String, res: ResourceRef, namespace: Option<String>, name: String, patch: Value) -> AppResult<Value> {
    st.clusters.api(&id).await?.patch(&res, namespace.as_deref(), &name, patch).await
}

#[tauri::command]
pub async fn res_delete(st: S<'_>, id: String, res: ResourceRef, namespace: Option<String>, name: String, force: bool) -> AppResult<()> {
    st.clusters.api(&id).await?.delete(&res, namespace.as_deref(), &name, force).await
}

#[tauri::command]
pub async fn res_scale(st: S<'_>, id: String, res: ResourceRef, namespace: String, name: String, replicas: i32) -> AppResult<()> {
    st.clusters.api(&id).await?.scale(&res, &namespace, &name, replicas).await
}

#[tauri::command]
pub async fn res_restart(st: S<'_>, id: String, res: ResourceRef, namespace: String, name: String) -> AppResult<()> {
    st.clusters.api(&id).await?.restart(&res, &namespace, &name).await
}

#[tauri::command]
pub async fn res_events(st: S<'_>, id: String, namespace: Option<String>, uid: String) -> AppResult<Vec<Value>> {
    st.clusters.api(&id).await?.events_for(namespace.as_deref(), &uid).await
}

#[tauri::command]
pub async fn node_cordon(st: S<'_>, id: String, node: String, unschedulable: bool) -> AppResult<()> {
    st.clusters.api(&id).await?.cordon(&node, unschedulable).await
}

#[tauri::command]
pub async fn node_drain(st: S<'_>, id: String, node: String) -> AppResult<DrainReport> {
    st.clusters.api(&id).await?.drain(&node).await
}

#[tauri::command]
pub async fn cronjob_trigger(st: S<'_>, id: String, namespace: String, name: String) -> AppResult<String> {
    st.clusters.api(&id).await?.trigger_cronjob(&namespace, &name).await
}
