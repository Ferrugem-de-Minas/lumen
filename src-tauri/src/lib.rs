//! Lumen — IDE desktop para Kubernetes em Tauri.

pub mod cluster;
pub mod i18n;
pub mod error;
pub mod helm;
pub mod kubeconfig;
pub mod logs;
pub mod mcp;
pub mod mem;
pub mod metrics;
pub mod portforward;
pub mod resources;
pub mod settings;
pub mod shell_env;
pub mod sso;
pub mod terminal;
pub mod updater;
pub mod util;
pub mod watch;

use cluster::{ClusterManager, ClusterStatus};
use error::{AppError, AppResult};
use resources::ResourceRef;
use serde::Serialize;
use serde_json::Value;
use settings::{Settings, SettingsStore, SsoProfile};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};

pub struct AppState {
    settings: Arc<SettingsStore>,
    sso: Arc<sso::SsoManager>,
    clusters: Arc<ClusterManager>,
    watches: watch::WatchManager,
    logs: logs::LogManager,
    terms: terminal::TerminalManager,
    forwards: portforward::PortForwardManager,
    config_dir: PathBuf,
}

type S<'a> = State<'a, AppState>;

// ---------- configurações e kubeconfigs ----------

#[tauri::command]
fn settings_get(st: S) -> Settings {
    st.settings.get()
}

#[tauri::command]
fn settings_save(st: S, settings: Settings) -> AppResult<Settings> {
    let before = st.settings.get();
    let out = st.settings.update(|s| *s = settings)?;
    // Ligações SSO mudaram: clientes em cache podem estar com a credencial errada.
    for (ctx, p) in before.context_sso.iter() {
        if out.context_sso.get(ctx) != Some(p) {
            st.clusters.drop_client(ctx);
        }
    }
    for (ctx, p) in out.context_sso.iter() {
        if before.context_sso.get(ctx) != Some(p) {
            st.clusters.drop_client(ctx);
        }
    }
    Ok(out)
}

#[tauri::command]
fn kubeconfig_add_path(st: S, path: String) -> AppResult<Settings> {
    Ok(st.settings.update(|s| {
        if !s.kubeconfig_paths.contains(&path) {
            s.kubeconfig_paths.push(path)
        }
    })?)
}

#[tauri::command]
fn kubeconfig_remove_path(st: S, path: String) -> AppResult<Settings> {
    Ok(st.settings.update(|s| s.kubeconfig_paths.retain(|p| p != &path))?)
}

/// Salva um kubeconfig colado na interface (como "Add from kubeconfig" do Lens).
#[tauri::command]
fn kubeconfig_add_text(st: S, name: String, yaml: String) -> AppResult<Settings> {
    let kc = kube::config::Kubeconfig::from_yaml(&yaml).map_err(|e| AppError::msg(crate::trf!("YAML inválido: {e}", "Invalid YAML: {e}")))?;
    if kc.contexts.is_empty() {
        return Err(AppError::msg(crate::i18n::tr("O kubeconfig não tem nenhum contexto", "The kubeconfig has no contexts")));
    }
    let safe: String = name.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' }).collect();
    let dir = st.config_dir.join("kubeconfigs");
    let path = dir.join(format!("{}.yaml", if safe.is_empty() { "kubeconfig".into() } else { safe }));
    util::write_private(&path, yaml.as_bytes())?;
    let p = path.display().to_string();
    Ok(st.settings.update(|s| {
        if !s.kubeconfig_paths.contains(&p) {
            s.kubeconfig_paths.push(p)
        }
    })?)
}

#[tauri::command]
fn contexts_list(st: S) -> Vec<kubeconfig::ContextInfo> {
    st.clusters.contexts()
}

// ---------- cluster ----------

#[tauri::command]
async fn cluster_connect(st: S<'_>, id: String, manual: bool) -> AppResult<ClusterStatus> {
    Ok(st.clusters.connect(&id, manual).await)
}

#[tauri::command]
fn cluster_disconnect(st: S, id: String) {
    st.watches.stop_context(&id);
    st.clusters.drop_client(&id);
}

#[tauri::command]
async fn cluster_api_resources(st: S<'_>, id: String) -> AppResult<Vec<resources::DiscoveredResource>> {
    resources::api_resources(st.clusters.client(&id).await?).await
}

#[tauri::command]
async fn cluster_namespaces(st: S<'_>, id: String) -> AppResult<Vec<String>> {
    let (c, ns) = st.clusters.client_and_ns(&id).await?;
    resources::namespaces(c, &ns).await
}

#[tauri::command]
async fn cluster_overview(st: S<'_>, id: String) -> AppResult<metrics::Overview> {
    metrics::overview(st.clusters.client(&id).await?).await
}

#[tauri::command]
async fn metrics_nodes(st: S<'_>, id: String) -> AppResult<std::collections::BTreeMap<String, metrics::Usage>> {
    metrics::node_usage(st.clusters.client(&id).await?).await
}

#[tauri::command]
async fn metrics_pods(st: S<'_>, id: String, namespace: Option<String>) -> AppResult<std::collections::BTreeMap<String, metrics::Usage>> {
    metrics::pod_usage(st.clusters.client(&id).await?, namespace.as_deref()).await
}

// ---------- recursos ----------

#[tauri::command]
async fn res_list(st: S<'_>, id: String, res: ResourceRef, namespace: Option<String>, selector: Option<String>) -> AppResult<Vec<Value>> {
    resources::list(st.clusters.client(&id).await?, &res, namespace.as_deref(), selector.as_deref()).await
}

#[tauri::command]
async fn res_get(st: S<'_>, id: String, res: ResourceRef, namespace: Option<String>, name: String) -> AppResult<Value> {
    resources::get(st.clusters.client(&id).await?, &res, namespace.as_deref(), &name).await
}

#[tauri::command]
async fn res_yaml(st: S<'_>, id: String, res: ResourceRef, namespace: Option<String>, name: String) -> AppResult<String> {
    resources::get_yaml(st.clusters.client(&id).await?, &res, namespace.as_deref(), &name).await
}

#[tauri::command]
async fn res_replace_yaml(st: S<'_>, id: String, res: ResourceRef, namespace: Option<String>, name: String, yaml: String) -> AppResult<Value> {
    resources::replace_yaml(st.clusters.client(&id).await?, &res, namespace.as_deref(), &name, &yaml).await
}

#[tauri::command]
async fn res_apply_yaml(st: S<'_>, id: String, yaml: String, namespace: Option<String>, dry_run: Option<bool>) -> AppResult<Vec<resources::ApplyResult>> {
    let (c, ns) = st.clusters.client_and_ns(&id).await?;
    resources::apply_yaml(c, &yaml, namespace.as_deref().filter(|n| !n.is_empty()).unwrap_or(&ns), dry_run.unwrap_or(false)).await
}

#[tauri::command]
async fn res_delete(st: S<'_>, id: String, res: ResourceRef, namespace: Option<String>, name: String, force: bool) -> AppResult<()> {
    resources::delete(st.clusters.client(&id).await?, &res, namespace.as_deref(), &name, force).await
}

#[tauri::command]
async fn res_scale(st: S<'_>, id: String, res: ResourceRef, namespace: String, name: String, replicas: i32) -> AppResult<()> {
    resources::scale(st.clusters.client(&id).await?, &res, &namespace, &name, replicas).await
}

#[tauri::command]
async fn res_restart(st: S<'_>, id: String, res: ResourceRef, namespace: String, name: String) -> AppResult<()> {
    resources::restart(st.clusters.client(&id).await?, &res, &namespace, &name).await
}

#[tauri::command]
async fn res_events(st: S<'_>, id: String, namespace: Option<String>, uid: String) -> AppResult<Vec<Value>> {
    resources::events_for(st.clusters.client(&id).await?, namespace.as_deref(), &uid).await
}

#[tauri::command]
async fn node_cordon(st: S<'_>, id: String, node: String, unschedulable: bool) -> AppResult<()> {
    resources::cordon(st.clusters.client(&id).await?, &node, unschedulable).await
}

#[tauri::command]
async fn node_drain(st: S<'_>, id: String, node: String) -> AppResult<resources::DrainReport> {
    resources::drain(st.clusters.client(&id).await?, &node).await
}

#[tauri::command]
async fn cronjob_trigger(st: S<'_>, id: String, namespace: String, name: String) -> AppResult<String> {
    resources::trigger_cronjob(st.clusters.client(&id).await?, &namespace, &name).await
}

// ---------- watch ----------

#[tauri::command]
async fn watch_start(app: AppHandle, st: S<'_>, id: String, res: ResourceRef, namespace: Option<String>) -> AppResult<String> {
    let client = st.clusters.client(&id).await?;
    Ok(st.watches.start(app, id, client, res, namespace.filter(|n| !n.is_empty())))
}

#[tauri::command]
fn watch_stop(st: S, watch_id: String) {
    st.watches.stop(&watch_id)
}

// ---------- logs ----------

#[tauri::command]
async fn logs_start(app: AppHandle, st: S<'_>, id: String, namespace: String, pod: String, opts: logs::LogOptions) -> AppResult<String> {
    let client = st.clusters.client(&id).await?;
    Ok(st.logs.start(app, client, namespace, pod, opts))
}

#[tauri::command]
fn logs_stop(st: S, log_id: String) {
    st.logs.stop(&log_id)
}

#[tauri::command]
async fn logs_save(st: S<'_>, id: String, namespace: String, pod: String, opts: logs::LogOptions, path: String) -> AppResult<()> {
    let text = logs::fetch_all(st.clusters.client(&id).await?, &namespace, &pod, opts).await?;
    std::fs::write(path, text)?;
    Ok(())
}

// ---------- terminais ----------

#[tauri::command]
async fn term_pod(
    app: AppHandle,
    st: S<'_>,
    id: String,
    namespace: String,
    pod: String,
    container: Option<String>,
    command: Option<Vec<String>>,
) -> AppResult<String> {
    let client = st.clusters.client(&id).await?;
    Ok(st.terms.open_pod(app, client, namespace, pod, container, command, None))
}

#[tauri::command]
async fn term_node(app: AppHandle, st: S<'_>, id: String, node: String) -> AppResult<String> {
    let client = st.clusters.client(&id).await?;
    let image = st.settings.get().node_shell_image;
    st.terms.open_node(app, client, node, image).await
}

#[tauri::command]
async fn term_local(app: AppHandle, st: S<'_>, id: Option<String>, namespace: Option<String>) -> AppResult<String> {
    let kc = match &id {
        Some(ctx) => Some(st.clusters.temp_kubeconfig(ctx).await?.0),
        None => None,
    };
    st.terms.open_local(app, kc, namespace)
}

#[tauri::command]
fn term_write(st: S, term_id: String, data: String) -> AppResult<()> {
    st.terms.write(&term_id, &data)
}

#[tauri::command]
fn term_resize(st: S, term_id: String, cols: u16, rows: u16) {
    st.terms.resize(&term_id, cols, rows)
}

#[tauri::command]
fn term_close(st: S, term_id: String) {
    st.terms.close(&term_id)
}

// ---------- port-forward ----------

#[tauri::command]
async fn pf_start(
    st: S<'_>,
    id: String,
    namespace: String,
    kind: String,
    name: String,
    port: u16,
    local_port: Option<u16>,
) -> AppResult<portforward::ForwardInfo> {
    let client = st.clusters.client(&id).await?;
    st.forwards.start(client, id, namespace, kind, name, port, local_port.unwrap_or(0)).await
}

#[tauri::command]
fn pf_stop(st: S, forward_id: String) {
    st.forwards.stop(&forward_id)
}

#[tauri::command]
fn pf_list(st: S) -> Vec<portforward::ForwardInfo> {
    st.forwards.list()
}

// ---------- helm ----------

async fn helm_for(st: &AppState, id: &str) -> AppResult<helm::Helm> {
    let bin = helm::helm_binary(st.settings.get().helm_path.as_deref())?;
    let (kubeconfig, info) = st.clusters.temp_kubeconfig(id).await?;
    Ok(helm::Helm { bin, kubeconfig, context: info.name })
}

#[tauri::command]
async fn helm_list(st: S<'_>, id: String, namespace: Option<String>) -> AppResult<Value> {
    helm_for(&st, &id).await?.list(namespace.as_deref()).await
}
#[tauri::command]
async fn helm_status(st: S<'_>, id: String, namespace: String, release: String) -> AppResult<Value> {
    helm_for(&st, &id).await?.status(&namespace, &release).await
}
#[tauri::command]
async fn helm_values(st: S<'_>, id: String, namespace: String, release: String, all: bool) -> AppResult<String> {
    helm_for(&st, &id).await?.values(&namespace, &release, all).await
}
#[tauri::command]
async fn helm_manifest(st: S<'_>, id: String, namespace: String, release: String, revision: Option<i64>) -> AppResult<String> {
    helm_for(&st, &id).await?.manifest(&namespace, &release, revision).await
}
#[tauri::command]
async fn helm_history(st: S<'_>, id: String, namespace: String, release: String) -> AppResult<Value> {
    helm_for(&st, &id).await?.history(&namespace, &release).await
}
#[tauri::command]
async fn helm_rollback(st: S<'_>, id: String, namespace: String, release: String, revision: i64) -> AppResult<String> {
    helm_for(&st, &id).await?.rollback(&namespace, &release, revision).await
}
#[tauri::command]
async fn helm_uninstall(st: S<'_>, id: String, namespace: String, release: String) -> AppResult<String> {
    helm_for(&st, &id).await?.uninstall(&namespace, &release).await
}
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn helm_upgrade_install(
    st: S<'_>,
    id: String,
    namespace: String,
    release: String,
    chart: String,
    version: Option<String>,
    values: String,
    create_namespace: bool,
) -> AppResult<String> {
    helm_for(&st, &id).await?.upgrade_install(&namespace, &release, &chart, version.as_deref(), &values, create_namespace).await
}
#[tauri::command]
async fn helm_repos(st: S<'_>, id: String) -> AppResult<Value> {
    helm_for(&st, &id).await?.repos().await
}
#[tauri::command]
async fn helm_repo_add(st: S<'_>, id: String, name: String, url: String) -> AppResult<String> {
    helm_for(&st, &id).await?.repo_add(&name, &url).await
}
#[tauri::command]
async fn helm_search(st: S<'_>, id: String, query: String) -> AppResult<Value> {
    helm_for(&st, &id).await?.search(&query).await
}
#[tauri::command]
async fn helm_show_values(st: S<'_>, id: String, chart: String, version: Option<String>) -> AppResult<String> {
    helm_for(&st, &id).await?.show_values(&chart, version.as_deref()).await
}

// ---------- SSO ----------

#[tauri::command]
fn sso_status(st: S) -> Vec<sso::SsoStatus> {
    st.sso.status_all()
}

#[tauri::command]
async fn sso_login(st: S<'_>, profile_id: String) -> AppResult<sso::SsoStatus> {
    let s = st.sso.login(&profile_id).await?;
    st.clusters.drop_clients_for_profile(&profile_id);
    Ok(s)
}

#[tauri::command]
fn sso_cancel(st: S, profile_id: String) {
    st.sso.cancel_login(&profile_id)
}

#[tauri::command]
async fn sso_logout(st: S<'_>, profile_id: String) -> AppResult<sso::SsoStatus> {
    let s = st.sso.logout(&profile_id).await?;
    st.clusters.drop_clients_for_profile(&profile_id);
    Ok(s)
}

#[tauri::command]
fn sso_profile_save(st: S, mut profile: SsoProfile) -> AppResult<SsoProfile> {
    profile.issuer_url = sso::oidc::normalize_issuer(&profile.issuer_url);
    if profile.issuer_url.is_empty() || profile.client_id.trim().is_empty() {
        return Err(AppError::msg(crate::i18n::tr("Informe o issuer e o client id", "Enter the issuer and the client id")));
    }
    if profile.id.is_empty() {
        profile.id = uuid::Uuid::new_v4().to_string();
    }
    let p = profile.clone();
    st.settings.update(|s| match s.sso_profiles.iter_mut().find(|x| x.id == p.id) {
        Some(x) => *x = p,
        None => s.sso_profiles.push(p),
    })?;
    st.clusters.drop_clients_for_profile(&profile.id);
    Ok(profile)
}

#[tauri::command]
fn sso_profile_delete(st: S, profile_id: String) -> AppResult<Settings> {
    st.clusters.drop_clients_for_profile(&profile_id);
    st.sso.remove_profile_data(&profile_id);
    Ok(st.settings.update(|s| {
        s.sso_profiles.retain(|p| p.id != profile_id);
        s.context_sso.retain(|_, p| p != &profile_id);
        if s.require_sso_profile.as_deref() == Some(profile_id.as_str()) {
            s.require_sso_profile = None;
        }
    })?)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DiscoveryCheck {
    issuer: String,
    authorization_endpoint: String,
    token_endpoint: String,
    end_session_endpoint: Option<String>,
    pkce_s256: bool,
}

/// Testa o issuer (discovery) antes de salvar o perfil.
#[tauri::command]
async fn sso_test(profile: SsoProfile) -> AppResult<DiscoveryCheck> {
    let http = sso::oidc::http_client(&profile)?;
    let m = sso::oidc::discover(&http, &profile.issuer_url).await?;
    Ok(DiscoveryCheck {
        pkce_s256: m.code_challenge_methods_supported.as_ref().map(|v| v.iter().any(|x| x == "S256")).unwrap_or(true),
        issuer: m.issuer,
        authorization_endpoint: m.authorization_endpoint,
        token_endpoint: m.token_endpoint,
        end_session_endpoint: m.end_session_endpoint,
    })
}

/// Cria um perfil SSO a partir de um contexto que usa kubelogin e liga o contexto a ele.
pub fn import_kubelogin_profile(store: &SettingsStore, context_id: &str) -> AppResult<SsoProfile> {
    let settings = store.get();
    let (_, info) = kubeconfig::find_context(&settings, context_id)?;
    let kubeconfig::AuthKind::Exec { kubelogin: Some(k), .. } = info.auth else {
        return Err(AppError::msg(crate::i18n::tr("Este contexto não usa kubelogin (oidc-login)", "This context doesn't use kubelogin (oidc-login)")));
    };
    let issuer = sso::oidc::normalize_issuer(&k.issuer_url);
    let existing = settings.sso_profiles.iter().find(|p| p.issuer_url == issuer && p.client_id == k.client_id).cloned();
    let profile = match existing {
        Some(p) => p,
        None => {
            // Só o que o kubelogin pede: o cliente pode recusar qualquer escopo a mais.
            let mut scopes = vec!["openid".to_string()];
            for s in &k.extra_scopes {
                if !scopes.contains(s) {
                    scopes.push(s.clone());
                }
            }
            let realm = issuer.rsplit("/realms/").next().filter(|_| issuer.contains("/realms/")).unwrap_or("OIDC");
            SsoProfile {
                id: uuid::Uuid::new_v4().to_string(),
                name: format!("Keycloak · {realm}"),
                issuer_url: issuer,
                client_id: k.client_id.clone(),
                client_secret: k.client_secret.clone(),
                scopes,
                redirect_port: k.listen_port.unwrap_or(8000),
                ..Default::default()
            }
        }
    };
    let p = profile.clone();
    store.update(|s| {
        if !s.sso_profiles.iter().any(|x| x.id == p.id) {
            s.sso_profiles.push(p.clone());
        }
        s.context_sso.insert(context_id.to_string(), p.id.clone());
    })?;
    Ok(profile)
}

#[tauri::command]
fn sso_import_kubelogin(st: S, context_id: String) -> AppResult<SsoProfile> {
    let p = import_kubelogin_profile(&st.settings, &context_id)?;
    st.clusters.drop_client(&context_id);
    Ok(p)
}

#[tauri::command]
fn sso_kubelogin_snippet(st: S, profile_id: String) -> AppResult<String> {
    let p = st.sso.profile(&profile_id)?;
    Ok(kubeconfig::kubelogin_user_yaml(&p.issuer_url, &p.client_id, p.client_secret.as_deref(), &p.scopes, p.redirect_port))
}

/// Erros do frontend vão para o log do backend (útil em builds sem devtools).
#[tauri::command]
fn frontend_log(level: String, message: String) {
    match level.as_str() {
        "error" => tracing::error!(target: "frontend", "{message}"),
        _ => tracing::info!(target: "frontend", "{message}"),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    version: String,
    config_dir: String,
    kubeconfig_files: Vec<String>,
    kubectl: Option<String>,
    helm: Option<String>,
    kubelogin: Option<String>,
    platform: String,
}

#[tauri::command]
fn app_info(st: S) -> AppInfo {
    let s = st.settings.get();
    let find = |n: &str| which::which(n).ok().map(|p| p.display().to_string());
    AppInfo {
        version: env!("CARGO_PKG_VERSION").into(),
        config_dir: st.config_dir.display().to_string(),
        kubeconfig_files: kubeconfig::kubeconfig_files(&s).iter().map(|p| p.display().to_string()).collect(),
        kubectl: s.kubectl_path.clone().or_else(|| find("kubectl")),
        helm: s.helm_path.clone().or_else(|| find("helm")),
        kubelogin: find("kubectl-oidc_login").or_else(|| find("kubelogin")),
        platform: std::env::consts::OS.into(),
    }
}

pub fn run() {
    mem::configure();
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info,kube=warn".into()))
        .init();
    // Antes de qualquer thread: PATH do shell de login para achar kubelogin/aws/gcloud.
    shell_env::apply_login_shell_env();
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let config_dir = app.path().app_config_dir().unwrap_or_else(|_| PathBuf::from(".lumen"));
            let cache_dir = app.path().app_cache_dir().unwrap_or_else(|_| config_dir.join("cache"));
            std::fs::create_dir_all(&config_dir)?;
            let settings = Arc::new(SettingsStore::load(config_dir.clone()));
            let handle = app.handle().clone();
            let opener: Arc<dyn Fn(&str) -> Result<(), String> + Send + Sync> =
                Arc::new(|url: &str| tauri_plugin_opener::open_url(url, None::<&str>).map_err(|e| e.to_string()));
            let notify_handle = handle.clone();
            let notify: Arc<dyn Fn(sso::SsoStatus) + Send + Sync> = Arc::new(move |s| {
                let _ = notify_handle.emit("lumen://sso", s);
            });
            let sso = Arc::new(sso::SsoManager::new(config_dir.join("sso"), settings.clone(), opener, notify));
            sso.spawn_refresher();
            let clusters = Arc::new(ClusterManager::new(settings.clone(), sso.clone(), cache_dir.join("kubeconfigs")));
            app.manage(AppState {
                settings,
                sso,
                clusters,
                watches: Default::default(),
                logs: Default::default(),
                terms: Default::default(),
                forwards: Default::default(),
                config_dir,
            });
            app.manage(mcp::McpState::default());
            mcp::start(&handle);
            updater::start(&handle);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            settings_get,
            settings_save,
            kubeconfig_add_path,
            kubeconfig_remove_path,
            kubeconfig_add_text,
            contexts_list,
            cluster_connect,
            cluster_disconnect,
            cluster_api_resources,
            cluster_namespaces,
            cluster_overview,
            metrics_nodes,
            metrics_pods,
            res_list,
            res_get,
            res_yaml,
            res_replace_yaml,
            res_apply_yaml,
            res_delete,
            res_scale,
            res_restart,
            res_events,
            node_cordon,
            node_drain,
            cronjob_trigger,
            watch_start,
            watch_stop,
            logs_start,
            logs_stop,
            logs_save,
            term_pod,
            term_node,
            term_local,
            term_write,
            term_resize,
            term_close,
            pf_start,
            pf_stop,
            pf_list,
            helm_list,
            helm_status,
            helm_values,
            helm_manifest,
            helm_history,
            helm_rollback,
            helm_uninstall,
            helm_upgrade_install,
            helm_repos,
            helm_repo_add,
            helm_search,
            helm_show_values,
            sso_status,
            sso_login,
            sso_cancel,
            sso_logout,
            sso_profile_save,
            sso_profile_delete,
            sso_test,
            sso_import_kubelogin,
            sso_kubelogin_snippet,
            app_info,
            frontend_log,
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
