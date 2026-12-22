use std::path::PathBuf;

use super::{Win, S};
use crate::application::transfer_service::Direction;
use crate::domain::files::{FileTarget, Listing};
use crate::domain::AppResult;

#[tauri::command]
pub async fn files_list(st: S<'_>, id: String, target: FileTarget) -> AppResult<Listing> {
    st.transfers.list(&id, &target).await
}

#[tauri::command]
pub async fn files_add_helper(st: S<'_>, id: String, target: FileTarget) -> AppResult<String> {
    st.transfers.add_helper(&id, &target).await
}

#[tauri::command]
pub async fn files_download(st: S<'_>, win: Win, id: String, target: FileTarget, local: PathBuf, dir: bool) -> AppResult<String> {
    st.transfers.start(win.label(), &id, target, Direction::Download { local, dir }).await
}

#[tauri::command]
pub async fn files_upload(st: S<'_>, win: Win, id: String, target: FileTarget, local: PathBuf) -> AppResult<String> {
    st.transfers.start(win.label(), &id, target, Direction::Upload { local }).await
}

#[tauri::command]
pub fn files_cancel(st: S, transfer_id: String) {
    st.transfers.cancel(&transfer_id)
}
