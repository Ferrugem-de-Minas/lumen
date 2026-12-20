use serde::Serialize;

use super::S;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    version: String,
    config_dir: String,
    kubeconfig_files: Vec<String>,
    kubectl: Option<String>,
    helm: Option<String>,
    kubelogin: Option<String>,
    platform: String,
}

#[tauri::command]
pub fn app_info(st: S) -> AppInfo {
    let s = st.settings.get();
    let find = |n: &str| which::which(n).ok().map(|p| p.display().to_string());
    AppInfo {
        version: env!("CARGO_PKG_VERSION").into(),
        config_dir: st.config_dir.display().to_string(),
        kubeconfig_files: st.contexts.files().iter().map(|p| p.display().to_string()).collect(),
        kubectl: s.kubectl_path.clone().or_else(|| find("kubectl")),
        helm: s.helm_path.clone().or_else(|| find("helm")),
        kubelogin: find("kubectl-oidc_login").or_else(|| find("kubelogin")),
        platform: std::env::consts::OS.into(),
    }
}

#[tauri::command]
pub fn frontend_log(level: String, message: String) {
    match level.as_str() {
        "error" => tracing::error!(target: "frontend", "{message}"),
        _ => tracing::info!(target: "frontend", "{message}"),
    }
}
