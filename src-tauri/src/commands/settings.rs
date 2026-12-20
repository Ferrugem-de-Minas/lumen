use super::S;
use crate::domain::context::ContextInfo;
use crate::domain::settings::Settings;
use crate::domain::AppResult;

#[tauri::command]
pub fn settings_get(st: S) -> Settings {
    st.settings.get()
}

#[tauri::command]
pub fn settings_save(st: S, settings: Settings) -> AppResult<Settings> {
    st.clusters.save_settings(settings)
}

#[tauri::command]
pub fn kubeconfig_add_path(st: S, path: String) -> AppResult<Settings> {
    st.contexts.add_path(path)
}

#[tauri::command]
pub fn kubeconfig_remove_path(st: S, path: String) -> AppResult<Settings> {
    st.contexts.remove_path(&path)
}

#[tauri::command]
pub fn kubeconfig_add_text(st: S, name: String, yaml: String) -> AppResult<Settings> {
    st.contexts.add_text(&name, &yaml)
}

#[tauri::command]
pub fn contexts_list(st: S) -> Vec<ContextInfo> {
    st.contexts.list()
}
