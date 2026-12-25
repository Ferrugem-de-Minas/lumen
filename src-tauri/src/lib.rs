//! Lumen — IDE desktop para Kubernetes em Tauri.

pub mod application;
mod commands;
pub mod domain;
pub mod i18n;
pub mod infrastructure;
pub mod mcp;
pub mod state;
mod tray;
pub mod updater;
mod windows;

use std::path::PathBuf;
use std::sync::Arc;

use tauri::Manager;

use commands::events::{SystemBrowser, TauriEvents};
use commands::{app, clusters, files, forwards, helm, resources, settings, sso, streams, terminals};
use state::AppState;

pub fn run() {
    infrastructure::mem::configure();
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info,kube=warn".into()))
        .init();
    // Antes de qualquer thread: PATH do shell de login para achar kubelogin/aws/gcloud.
    infrastructure::shell_env::apply_login_shell_env();
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();

    tauri::Builder::default()
        // Primeiro: abrir o Lumen de novo traz de volta a janela que já está rodando (talvez escondida na bandeja).
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| tray::show(app)))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let config_dir = app.path().app_config_dir().unwrap_or_else(|_| PathBuf::from(".lumen"));
            let cache_dir = app.path().app_cache_dir().unwrap_or_else(|_| config_dir.join("cache"));
            std::fs::create_dir_all(&config_dir)?;
            let handle = app.handle().clone();
            let state = AppState::build(&config_dir, &cache_dir, Arc::new(SystemBrowser), Arc::new(TauriEvents(handle.clone())));
            tauri::async_runtime::spawn(state.sso.clone().keep_fresh());
            app.manage(state);
            app.manage(mcp::McpState::default());
            mcp::start(&handle);
            updater::start(&handle);
            tray::start(&handle);
            Ok(())
        })
        .on_window_event(windows::on_window_event)
        .invoke_handler(tauri::generate_handler![
            settings::settings_get,
            settings::settings_save,
            settings::kubeconfig_add_path,
            settings::kubeconfig_remove_path,
            settings::kubeconfig_add_text,
            settings::contexts_list,
            clusters::cluster_connect,
            clusters::cluster_disconnect,
            clusters::cluster_api_resources,
            clusters::cluster_namespaces,
            clusters::cluster_overview,
            clusters::metrics_nodes,
            clusters::metrics_pods,
            clusters::metrics_history,
            clusters::metrics_check,
            resources::res_list,
            resources::res_get,
            resources::res_yaml,
            resources::res_replace_yaml,
            resources::res_apply_yaml,
            resources::res_patch,
            resources::res_delete,
            resources::res_scale,
            resources::res_restart,
            resources::res_events,
            resources::node_cordon,
            resources::node_drain,
            resources::cronjob_trigger,
            streams::watch_start,
            streams::watch_stop,
            streams::logs_start,
            streams::logs_stop,
            streams::logs_save,
            streams::workload_logs_start,
            streams::workload_logs_fetch,
            streams::workload_logs_save,
            files::files_list,
            files::files_add_helper,
            files::files_download,
            files::files_upload,
            files::files_cancel,
            windows::window_open,
            windows::window_list,
            windows::window_close,
            terminals::term_pod,
            terminals::term_node,
            terminals::term_local,
            terminals::term_write,
            terminals::term_resize,
            terminals::term_close,
            forwards::pf_start,
            forwards::pf_stop,
            forwards::pf_list,
            helm::helm_list,
            helm::helm_status,
            helm::helm_values,
            helm::helm_manifest,
            helm::helm_history,
            helm::helm_rollback,
            helm::helm_uninstall,
            helm::helm_upgrade_install,
            helm::helm_repos,
            helm::helm_repo_add,
            helm::helm_search,
            helm::helm_show_values,
            sso::sso_status,
            sso::sso_login,
            sso::sso_cancel,
            sso::sso_logout,
            sso::sso_profile_save,
            sso::sso_profile_delete,
            sso::sso_test,
            sso::sso_import_kubelogin,
            sso::sso_kubelogin_snippet,
            app::app_info,
            app::frontend_log,
            mcp::mcp_command,
            mcp::mcp_attention,
            mcp::mcp_ready,
            mcp::mcp_reply,
        ])
        .build(tauri::generate_context!())
        .expect("erro ao iniciar o Lumen")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                mcp::stop();
                updater::install_on_exit(app);
            }
        });
}
