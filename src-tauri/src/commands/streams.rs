use super::S;
use crate::domain::resource::ResourceRef;
use crate::domain::stream::LogOptions;
use crate::domain::AppResult;

#[tauri::command]
pub async fn watch_start(st: S<'_>, id: String, res: ResourceRef, namespace: Option<String>) -> AppResult<String> {
    let api = st.clusters.api(&id).await?;
    Ok(st.streams.start_watch(id, api, res, namespace.filter(|n| !n.is_empty())))
}

#[tauri::command]
pub fn watch_stop(st: S, watch_id: String) {
    st.streams.stop_watch(&watch_id)
}

#[tauri::command]
pub async fn logs_start(st: S<'_>, id: String, namespace: String, pod: String, opts: LogOptions) -> AppResult<String> {
    let api = st.clusters.api(&id).await?;
    Ok(st.streams.start_logs(api, namespace, pod, opts))
}

#[tauri::command]
pub fn logs_stop(st: S, log_id: String) {
    st.streams.stop_logs(&log_id)
}

#[tauri::command]
pub async fn logs_save(st: S<'_>, id: String, namespace: String, pod: String, opts: LogOptions, path: String) -> AppResult<()> {
    let text = st.clusters.api(&id).await?.fetch_logs(&namespace, &pod, opts).await?;
    std::fs::write(path, text)?;
    Ok(())
}
