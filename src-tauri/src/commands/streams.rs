use super::{Win, S};
use crate::domain::resource::ResourceRef;
use crate::domain::stream::{LogOptions, WorkloadRef};
use crate::domain::AppResult;

#[tauri::command]
pub async fn watch_start(st: S<'_>, win: Win, id: String, res: ResourceRef, namespace: Option<String>) -> AppResult<String> {
    let api = st.clusters.api(&id).await?;
    Ok(st.streams.start_watch(win.label(), id, api, res, namespace.filter(|n| !n.is_empty())))
}

#[tauri::command]
pub fn watch_stop(st: S, watch_id: String) {
    st.streams.stop_watch(&watch_id)
}

#[tauri::command]
pub async fn logs_start(st: S<'_>, win: Win, id: String, namespace: String, pod: String, opts: LogOptions) -> AppResult<String> {
    let api = st.clusters.api(&id).await?;
    Ok(st.streams.start_logs(win.label(), api, namespace, pod, opts))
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

#[tauri::command]
pub async fn workload_logs_start(st: S<'_>, win: Win, id: String, workload: WorkloadRef, opts: LogOptions) -> AppResult<String> {
    let api = st.clusters.api(&id).await?;
    Ok(st.streams.start_workload_logs(win.label(), api, workload, opts))
}

#[tauri::command]
pub async fn workload_logs_fetch(st: S<'_>, id: String, workload: WorkloadRef, opts: LogOptions) -> AppResult<String> {
    st.clusters.api(&id).await?.fetch_workload_logs(&workload, opts).await
}

#[tauri::command]
pub async fn workload_logs_save(st: S<'_>, id: String, workload: WorkloadRef, opts: LogOptions, path: String) -> AppResult<()> {
    let text = st.clusters.api(&id).await?.fetch_workload_logs(&workload, opts).await?;
    std::fs::write(path, text)?;
    Ok(())
}
