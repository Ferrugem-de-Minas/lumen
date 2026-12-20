use super::S;
use crate::domain::forward::{ForwardInfo, ForwardTarget};
use crate::domain::AppResult;

#[tauri::command]
pub async fn pf_start(
    st: S<'_>,
    id: String,
    namespace: String,
    kind: String,
    name: String,
    port: u16,
    local_port: Option<u16>,
) -> AppResult<ForwardInfo> {
    st.forwards.start(id, ForwardTarget { namespace, kind, name, port }, local_port.unwrap_or(0)).await
}

#[tauri::command]
pub fn pf_stop(st: S, forward_id: String) {
    st.forwards.stop(&forward_id)
}

#[tauri::command]
pub fn pf_list(st: S) -> Vec<ForwardInfo> {
    st.forwards.list()
}
