use super::{Win, S};
use crate::domain::AppResult;

#[tauri::command]
pub async fn term_pod(st: S<'_>, win: Win, id: String, namespace: String, pod: String, container: Option<String>, command: Option<Vec<String>>) -> AppResult<String> {
    st.terminals.open_pod(win.label(), &id, namespace, pod, container, command).await
}

#[tauri::command]
pub async fn term_node(st: S<'_>, win: Win, id: String, node: String) -> AppResult<String> {
    st.terminals.open_node(win.label(), &id, &node).await
}

#[tauri::command]
pub async fn term_local(st: S<'_>, win: Win, id: Option<String>, namespace: Option<String>) -> AppResult<String> {
    st.terminals.open_local(win.label(), id.as_deref(), namespace.as_deref()).await
}

#[tauri::command]
pub fn term_write(st: S, term_id: String, data: String) -> AppResult<()> {
    st.sessions.write(&term_id, &data)
}

#[tauri::command]
pub fn term_resize(st: S, term_id: String, cols: u16, rows: u16) {
    st.sessions.resize(&term_id, cols, rows)
}

#[tauri::command]
pub fn term_close(st: S, term_id: String) {
    st.sessions.close(&term_id)
}
