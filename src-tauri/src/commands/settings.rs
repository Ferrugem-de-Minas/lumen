use tauri::AppHandle;

use super::S;
use crate::domain::context::ContextInfo;
use crate::domain::settings::Settings;
use crate::domain::AppResult;
use crate::windows;

#[tauri::command]
pub fn settings_get(st: S) -> Settings {
    st.settings.get()
}

#[tauri::command]
pub fn settings_save(st: S, app: AppHandle, settings: Settings) -> AppResult<Settings> {
    let saved = st.clusters.save_settings(settings)?;
    windows::settings_changed(&app);
    Ok(saved)
}

#[tauri::command]
pub fn kubeconfig_add_path(st: S, app: AppHandle, path: String) -> AppResult<Settings> {
    let saved = st.contexts.add_path(path)?;
    windows::settings_changed(&app);
    Ok(saved)
}

#[tauri::command]
pub fn kubeconfig_remove_path(st: S, app: AppHandle, path: String) -> AppResult<Settings> {
    let saved = st.contexts.remove_path(&path)?;
    windows::settings_changed(&app);
    Ok(saved)
}

#[tauri::command]
pub fn kubeconfig_add_text(st: S, app: AppHandle, name: String, yaml: String) -> AppResult<Settings> {
    let saved = st.contexts.add_text(&name, &yaml)?;
    windows::settings_changed(&app);
    Ok(saved)
}

#[tauri::command]
pub fn contexts_list(st: S) -> Vec<ContextInfo> {
    st.contexts.list()
}
