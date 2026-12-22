//! Raiz de composição: o único lugar que conhece todas as implementações
//! concretas e as liga aos serviços.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::application::ports::{BrowserOpener, EventSink};
use crate::application::{
    ClusterService, ContextService, ForwardService, HelmService, HistoryService, LoginService, ProfileService, PromptService, SettingsService, SsoService,
    StreamService, TerminalService, TerminalSessions, TransferService, TunnelService,
};
use crate::infrastructure::credential_plugin::ExecPlugins;
use crate::infrastructure::helm_cli::SystemHelm;
use crate::infrastructure::kube::KubeConnector;
use crate::infrastructure::kubeconfig::KubeconfigFiles;
use crate::infrastructure::local_shell::SystemShell;
use crate::infrastructure::oidc::OidcProvider;
use crate::infrastructure::persistence::{SessionFiles, SettingsFile};
use crate::infrastructure::prometheus::HttpPrometheus;
use crate::infrastructure::ssh_cli::SystemSsh;

pub struct AppState {
    pub settings: Arc<SettingsService>,
    pub contexts: Arc<ContextService>,
    pub sso: Arc<SsoService>,
    pub profiles: Arc<ProfileService>,
    pub clusters: Arc<ClusterService>,
    pub streams: Arc<StreamService>,
    pub terminals: Arc<TerminalService>,
    pub sessions: Arc<TerminalSessions>,
    pub transfers: Arc<TransferService>,
    pub history: Arc<HistoryService>,
    pub forwards: Arc<ForwardService>,
    pub helm: Arc<HelmService>,
    pub config_dir: PathBuf,
}

impl AppState {
    pub fn build(config_dir: &Path, cache_dir: &Path, browser: Arc<dyn BrowserOpener>, events: Arc<dyn EventSink>) -> Self {
        let kubeconfigs = Arc::new(KubeconfigFiles::new(config_dir.join("kubeconfigs"), cache_dir.join("kubeconfigs")));
        let provider = Arc::new(OidcProvider::default());
        let sso_files = Arc::new(SessionFiles::new(config_dir.join("sso")));

        let settings = Arc::new(SettingsService::new(Arc::new(SettingsFile::new(config_dir))));
        let contexts = Arc::new(ContextService::new(settings.clone(), kubeconfigs.clone()));
        let sso = Arc::new(SsoService::new(settings.clone(), sso_files, provider.clone(), browser, events.clone()));
        let sessions = Arc::new(TerminalSessions::new(events.clone()));
        let prompts = Arc::new(PromptService::new(sessions.clone(), events.clone()));
        let logins = Arc::new(LoginService::new(Arc::new(ExecPlugins::new(cache_dir.join("logins"))), prompts.clone()));
        let tunnels = Arc::new(TunnelService::new(Arc::new(SystemSsh), prompts));
        let clusters = Arc::new(ClusterService::new(settings.clone(), sso.clone(), kubeconfigs.clone(), Arc::new(KubeConnector), logins, tunnels));
        let profiles = Arc::new(ProfileService::new(settings.clone(), sso.clone(), clusters.clone(), kubeconfigs, provider));
        let streams = Arc::new(StreamService::new(events.clone()));
        let terminals = Arc::new(TerminalService::new(settings.clone(), clusters.clone(), Arc::new(SystemShell), sessions.clone()));
        let transfers = Arc::new(TransferService::new(settings.clone(), clusters.clone(), events));
        let history = Arc::new(HistoryService::new(settings.clone(), clusters.clone(), Arc::new(HttpPrometheus)));
        let forwards = Arc::new(ForwardService::new(clusters.clone()));
        let helm = Arc::new(HelmService::new(settings.clone(), clusters.clone(), Arc::new(SystemHelm)));

        Self { settings, contexts, sso, profiles, clusters, streams, terminals, sessions, transfers, history, forwards, helm, config_dir: config_dir.to_path_buf() }
    }
}
