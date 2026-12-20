use super::S;
use crate::domain::settings::{Settings, SsoProfile};
use crate::domain::sso::{DiscoveryCheck, SsoStatus};
use crate::domain::AppResult;

#[tauri::command]
pub fn sso_status(st: S) -> Vec<SsoStatus> {
    st.sso.status_all()
}

#[tauri::command]
pub fn sso_cancel(st: S, profile_id: String) {
    st.sso.cancel_login(&profile_id)
}

#[tauri::command]
pub async fn sso_login(st: S<'_>, profile_id: String) -> AppResult<SsoStatus> {
    st.profiles.login(&profile_id).await
}

#[tauri::command]
pub async fn sso_logout(st: S<'_>, profile_id: String) -> AppResult<SsoStatus> {
    st.profiles.logout(&profile_id).await
}

#[tauri::command]
pub fn sso_profile_save(st: S, profile: SsoProfile) -> AppResult<SsoProfile> {
    st.profiles.save(profile)
}

#[tauri::command]
pub fn sso_profile_delete(st: S, profile_id: String) -> AppResult<Settings> {
    st.profiles.delete(&profile_id)
}

#[tauri::command]
pub async fn sso_test(st: S<'_>, profile: SsoProfile) -> AppResult<DiscoveryCheck> {
    st.profiles.check(&profile).await
}

#[tauri::command]
pub fn sso_import_kubelogin(st: S, context_id: String) -> AppResult<SsoProfile> {
    st.profiles.import_kubelogin(&context_id)
}

#[tauri::command]
pub fn sso_kubelogin_snippet(st: S, profile_id: String) -> AppResult<String> {
    st.profiles.kubelogin_snippet(&profile_id)
}
