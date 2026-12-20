use serde_json::Value;

use super::S;
use crate::domain::AppResult;

#[tauri::command]
pub async fn helm_list(st: S<'_>, id: String, namespace: Option<String>) -> AppResult<Value> {
    st.helm.list(&id, namespace.as_deref()).await
}

#[tauri::command]
pub async fn helm_status(st: S<'_>, id: String, namespace: String, release: String) -> AppResult<Value> {
    st.helm.status(&id, &namespace, &release).await
}

#[tauri::command]
pub async fn helm_values(st: S<'_>, id: String, namespace: String, release: String, all: bool) -> AppResult<String> {
    st.helm.values(&id, &namespace, &release, all).await
}

#[tauri::command]
pub async fn helm_manifest(st: S<'_>, id: String, namespace: String, release: String, revision: Option<i64>) -> AppResult<String> {
    st.helm.manifest(&id, &namespace, &release, revision).await
}

#[tauri::command]
pub async fn helm_history(st: S<'_>, id: String, namespace: String, release: String) -> AppResult<Value> {
    st.helm.history(&id, &namespace, &release).await
}

#[tauri::command]
pub async fn helm_rollback(st: S<'_>, id: String, namespace: String, release: String, revision: i64) -> AppResult<String> {
    st.helm.rollback(&id, &namespace, &release, revision).await
}

#[tauri::command]
pub async fn helm_uninstall(st: S<'_>, id: String, namespace: String, release: String) -> AppResult<String> {
    st.helm.uninstall(&id, &namespace, &release).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn helm_upgrade_install(
    st: S<'_>,
    id: String,
    namespace: String,
    release: String,
    chart: String,
    version: Option<String>,
    values: String,
    create_namespace: bool,
) -> AppResult<String> {
    st.helm.upgrade_install(&id, &namespace, &release, &chart, version.as_deref(), &values, create_namespace).await
}

#[tauri::command]
pub async fn helm_repos(st: S<'_>, id: String) -> AppResult<Value> {
    st.helm.repos(&id).await
}

#[tauri::command]
pub async fn helm_repo_add(st: S<'_>, id: String, name: String, url: String) -> AppResult<String> {
    st.helm.repo_add(&id, &name, &url).await
}

#[tauri::command]
pub async fn helm_search(st: S<'_>, id: String, query: String) -> AppResult<Value> {
    st.helm.search(&id, &query).await
}

#[tauri::command]
pub async fn helm_show_values(st: S<'_>, id: String, chart: String, version: Option<String>) -> AppResult<String> {
    st.helm.show_values(&id, &chart, version.as_deref()).await
}
