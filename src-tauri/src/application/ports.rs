//! Contratos que a camada de aplicação espera da infraestrutura.
//! Nos testes, cada um pode ser trocado por uma versão de mentira.

use crate::domain::context::ContextInfo;
use crate::domain::files::{FileTarget, Listing, TransferMsg};
use crate::domain::forward::ForwardTarget;
use crate::domain::metrics::{Overview, Usage};
use crate::domain::metrics_source::MetricsSource;
use crate::domain::prompt::PromptMsg;
use crate::domain::resource::{ApplyResult, DiscoveredResource, DrainReport, ResourceRef};
use crate::domain::settings::{Settings, SsoProfile};
use crate::domain::ssh::SshBastion;
use crate::domain::sso::{DiscoveryCheck, Grant, Session, SsoStatus};
use crate::domain::stream::{LogMsg, LogOptions, WatchMsg, WorkloadRef};
use crate::domain::{AppError, AppResult};
use async_trait::async_trait;
use parking_lot::Mutex;
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tokio::sync::mpsc::UnboundedReceiver;
use tokio_util::sync::CancellationToken;

// ---------- arquivos ----------

pub trait SettingsStore: Send + Sync {
    fn load(&self) -> Settings;
    fn save(&self, settings: &Settings) -> AppResult<()>;
}

/// O que muda no kubeconfig para chegar a um cluster.
#[derive(Debug, Clone, Default)]
pub struct Access {
    /// Token do SSO ou do plugin de login, no lugar da credencial do kubeconfig.
    pub token_file: Option<PathBuf>,
    /// Certificado e chave devolvidos pelo plugin de login.
    pub certificate: Option<(PathBuf, PathBuf)>,
    /// Proxy do túnel SSH.
    pub proxy_url: Option<String>,
}

/// Arquivos de kubeconfig do computador.
pub trait KubeconfigStore: Send + Sync {
    fn files(&self, settings: &Settings) -> Vec<PathBuf>;
    fn contexts(&self, settings: &Settings) -> Vec<ContextInfo>;
    fn find(&self, settings: &Settings, id: &str) -> AppResult<ContextInfo>;
    /// Confere e salva um kubeconfig colado na interface. Devolve o caminho.
    fn save_text(&self, name: &str, yaml: &str) -> AppResult<PathBuf>;
    /// Kubeconfig temporário só com este contexto, para kubectl e helm.
    fn write_single(&self, settings: &Settings, id: &str, access: &Access) -> AppResult<PathBuf>;
}

/// Sessões de SSO e o arquivo com o token vigente, lido pelo kube-rs, kubectl e helm.
pub trait SessionStore: Send + Sync {
    fn load_all(&self) -> Vec<Session>;
    fn save(&self, session: &Session, bearer: &str) -> AppResult<()>;
    fn remove(&self, profile_id: &str);
    fn token_path(&self, profile_id: &str) -> PathBuf;
    fn has_token(&self, profile_id: &str) -> bool;
}

// ---------- interface ----------

/// Avisos para a interface. A camada de comandos implementa isto com eventos do Tauri.
pub trait EventSink: Send + Sync {
    fn watch(&self, msg: WatchMsg);
    fn logs(&self, msg: LogMsg);
    fn terminal_data(&self, id: &str, bytes: &[u8]);
    fn terminal_exit(&self, id: &str, message: Option<String>);
    fn sso(&self, status: SsoStatus);
    fn prompt(&self, msg: PromptMsg);
    fn transfer(&self, msg: TransferMsg);
}

pub trait BrowserOpener: Send + Sync {
    fn open(&self, url: &str) -> Result<(), String>;
}

// ---------- SSO ----------

/// O que acontece durante um login, antes de ele terminar.
pub trait LoginProgress: Send + Sync {
    /// O cliente só aceitou estes escopos.
    fn scopes_accepted(&self, scopes: &[String]) -> AppResult<()>;
    /// A página de login está pronta para abrir.
    fn page_ready(&self, url: &str);
}

pub enum RefreshError {
    /// O provedor recusou a renovação.
    Refused(AppError),
    /// Não deu para pedir, ou a resposta não confere.
    Failed(AppError),
}

impl From<AppError> for RefreshError {
    fn from(e: AppError) -> Self {
        Self::Failed(e)
    }
}

#[async_trait]
pub trait IdentityProvider: Send + Sync {
    /// Login interativo: só termina quando o navegador volta, no cancelamento ou no prazo.
    async fn login(&self, profile: &SsoProfile, progress: &dyn LoginProgress, cancel: CancellationToken) -> AppResult<Grant>;
    async fn refresh(&self, profile: &SsoProfile, refresh_token: &str) -> Result<Grant, RefreshError>;
    /// Encerra a sessão no provedor, quando dá.
    async fn logout(&self, profile: &SsoProfile, refresh_token: &str);
    async fn check(&self, profile: &SsoProfile) -> AppResult<DiscoveryCheck>;
}

// ---------- terminais ----------

/// As pontas de um terminal aberto na interface.
pub struct TerminalIo {
    pub input: UnboundedReceiver<Vec<u8>>,
    pub resize: UnboundedReceiver<(u16, u16)>,
    pub cancel: CancellationToken,
    pub output: Arc<dyn Fn(&[u8]) + Send + Sync>,
}

/// Um shell pronto para rodar. Termina quando o processo acaba ou a pessoa fecha.
#[async_trait]
pub trait Shell: Send {
    async fn run(self: Box<Self>, io: TerminalIo) -> AppResult<()>;
}

/// O que rodar num container.
pub struct PodShell {
    pub namespace: String,
    pub pod: String,
    pub container: Option<String>,
    pub command: Vec<String>,
}

pub trait LocalShell: Send + Sync {
    fn open(&self, kubeconfig: Option<&Path>, namespace: Option<&str>) -> AppResult<Box<dyn Shell>>;
}

// ---------- conexão ----------

/// O `ssh` do computador, com o ~/.ssh/config, as chaves e o agent da pessoa.
#[async_trait]
pub trait SshClient: Send + Sync {
    fn free_port(&self) -> AppResult<u16>;
    /// Um `ssh` que abre o proxy SOCKS em `local_port`. Em `batch`, falha em vez de perguntar.
    fn tunnel(&self, bastion: &SshBastion, local_port: u16, batch: bool) -> AppResult<Box<dyn Shell>>;
    /// Só termina quando a porta local atende.
    async fn listening(&self, local_port: u16);
}

/// O que o plugin de login devolveu, já em arquivos que só a pessoa lê.
#[derive(Debug, Clone, Default)]
pub struct PluginLogin {
    pub token_file: Option<PathBuf>,
    pub certificate: Option<(PathBuf, PathBuf)>,
    /// Segundos desde 1970. `None`: vale até o cluster recusar.
    pub expires_at: Option<i64>,
}

/// Uma execução do plugin e como ler a resposta depois que ele termina.
pub type PluginRun = (Box<dyn Shell>, Box<dyn FnOnce() -> AppResult<PluginLogin> + Send>);

pub trait CredentialPlugins: Send + Sync {
    /// Prepara o plugin de credenciais (`exec`) do kubeconfig para rodar num terminal.
    fn prepare(&self, settings: &Settings, id: &str) -> AppResult<PluginRun>;
}

/// Consultas a um Prometheus que fica fora do cluster.
#[async_trait]
pub trait PrometheusClient: Send + Sync {
    /// GET em `path` (ex.: `api/v1/query_range`).
    async fn get(&self, source: &MetricsSource, path: &str, params: &[(&str, String)]) -> AppResult<Value>;
}

// ---------- cluster ----------

/// Conexões já feitas e último erro de um encaminhamento de porta.
#[derive(Default)]
pub struct ForwardCounters {
    connections: AtomicU64,
    last_error: Mutex<Option<String>>,
}

impl ForwardCounters {
    pub fn connected(&self) {
        self.connections.fetch_add(1, Ordering::Relaxed);
    }

    pub fn failed(&self, message: String) {
        *self.last_error.lock() = Some(message);
    }

    pub fn read(&self) -> (u64, Option<String>) {
        (self.connections.load(Ordering::Relaxed), self.last_error.lock().clone())
    }
}

pub struct ServerVersion {
    pub version: String,
    pub platform: String,
}

#[derive(Clone)]
pub struct Connection {
    pub api: Arc<dyn ClusterApi>,
    pub default_namespace: String,
}

#[async_trait]
pub trait ClusterConnector: Send + Sync {
    /// Monta o cliente do contexto, sem falar com o servidor ainda.
    async fn connect(&self, settings: &Settings, id: &str, access: &Access) -> AppResult<Connection>;
}

/// Um cluster conectado.
#[async_trait]
pub trait ClusterApi: Send + Sync {
    async fn version(&self) -> AppResult<ServerVersion>;
    async fn api_resources(&self) -> AppResult<Vec<DiscoveredResource>>;
    /// Sem permissão para listar, devolve só o namespace padrão.
    async fn namespaces(&self, default_ns: &str) -> AppResult<Vec<String>>;
    async fn overview(&self) -> AppResult<Overview>;
    async fn node_usage(&self) -> AppResult<BTreeMap<String, Usage>>;
    async fn pod_usage(&self, ns: Option<&str>) -> AppResult<BTreeMap<String, Usage>>;

    async fn list(&self, r: &ResourceRef, ns: Option<&str>, selector: Option<&str>) -> AppResult<Vec<Value>>;
    async fn get(&self, r: &ResourceRef, ns: Option<&str>, name: &str) -> AppResult<Value>;
    async fn get_yaml(&self, r: &ResourceRef, ns: Option<&str>, name: &str) -> AppResult<String>;
    async fn replace_yaml(&self, r: &ResourceRef, ns: Option<&str>, name: &str, yaml: &str) -> AppResult<Value>;
    async fn apply_yaml(&self, yaml: &str, default_ns: &str, dry_run: bool) -> AppResult<Vec<ApplyResult>>;
    /// Muda só os campos do `patch` (JSON merge patch); `null` tira o campo.
    async fn patch(&self, r: &ResourceRef, ns: Option<&str>, name: &str, patch: Value) -> AppResult<Value>;
    async fn delete(&self, r: &ResourceRef, ns: Option<&str>, name: &str, force: bool) -> AppResult<()>;
    async fn events_for(&self, ns: Option<&str>, uid: &str) -> AppResult<Vec<Value>>;

    async fn scale(&self, r: &ResourceRef, ns: &str, name: &str, replicas: i32) -> AppResult<()>;
    async fn restart(&self, r: &ResourceRef, ns: &str, name: &str) -> AppResult<()>;
    async fn cordon(&self, node: &str, unschedulable: bool) -> AppResult<()>;
    async fn drain(&self, node: &str) -> AppResult<DrainReport>;
    async fn trigger_cronjob(&self, ns: &str, name: &str) -> AppResult<String>;

    /// Manda as mudanças para `events` até a task ser abortada.
    async fn watch(&self, id: &str, r: &ResourceRef, ns: Option<&str>, events: &dyn EventSink);
    /// Manda as linhas para `events` até o log acabar ou a task ser abortada.
    async fn follow_logs(&self, id: &str, ns: &str, pod: &str, opts: &LogOptions, events: &dyn EventSink);
    async fn fetch_logs(&self, ns: &str, pod: &str, opts: LogOptions) -> AppResult<String>;
    /// Logs de todos os pods de um workload, inclusive os que nascerem depois.
    async fn follow_workload_logs(&self, id: &str, w: &WorkloadRef, opts: &LogOptions, events: &dyn EventSink);
    async fn fetch_workload_logs(&self, w: &WorkloadRef, opts: LogOptions) -> AppResult<String>;

    async fn list_files(&self, t: &FileTarget) -> AppResult<Listing>;
    /// Põe no pod um container temporário que enxerga os arquivos de `t`. Devolve o nome dele.
    /// Ele não pode ser tirado: só some quando o pod for recriado.
    async fn add_file_helper(&self, t: &FileTarget, image: &str) -> AppResult<String>;
    /// Copia para `local`. Uma pasta vira uma pasta. `progress` recebe os bytes já copiados.
    async fn download(&self, t: &FileTarget, local: &Path, dir: bool, progress: &(dyn Fn(u64) + Send + Sync)) -> AppResult<u64>;
    /// Copia o arquivo ou a pasta `local` para dentro da pasta `t.path`.
    async fn upload(&self, t: &FileTarget, local: &Path, progress: &(dyn Fn(u64) + Send + Sync)) -> AppResult<u64>;

    /// GET num Service do cluster, por dentro do servidor da API. `service` é "namespace/nome:porta".
    async fn service_get(&self, service: &str, path: &str, params: &[(&str, String)]) -> AppResult<Value>;

    fn pod_shell(&self, shell: PodShell) -> Box<dyn Shell>;
    /// Cria o pod que dá acesso ao nó. Ele é apagado quando o shell termina.
    async fn node_shell(&self, node: &str, image: &str) -> AppResult<Box<dyn Shell>>;
    /// Abre a porta local e atende em segundo plano. Devolve a porta aberta.
    async fn port_forward(&self, target: ForwardTarget, local_port: u16, counters: Arc<ForwardCounters>, cancel: CancellationToken) -> AppResult<u16>;
}

// ---------- helm ----------

/// Como chamar o helm para um cluster.
pub struct HelmTarget {
    pub binary: PathBuf,
    pub kubeconfig: PathBuf,
    pub context: String,
}

#[async_trait]
pub trait HelmCli: Send + Sync {
    fn find(&self, custom: Option<&str>) -> AppResult<PathBuf>;
    /// Roda o helm e devolve a saída.
    async fn run(&self, target: &HelmTarget, args: &[&str], stdin: Option<&str>) -> AppResult<String>;
}
