//! Clusters pelo kube-rs.

mod exec;
mod files;
mod logs;
mod metrics;
mod port_forward;
mod resources;
mod rows;
mod watch;
mod workload_logs;
mod workloads;

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use kube::config::KubeConfigOptions;
use kube::{Client, Config};
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use super::kubeconfig;
use crate::application::ports::{Access, ClusterApi, ClusterConnector, Connection, EventSink, ForwardCounters, PodShell, ServerVersion, Shell};
use crate::domain::files::{FileTarget, Listing};
use crate::domain::forward::ForwardTarget;
use crate::domain::metrics::{Overview, Usage};
use crate::domain::resource::{ApplyResult, DiscoveredResource, DrainReport, ResourceRef};
use crate::domain::settings::Settings;
use crate::domain::stream::{LogOptions, WorkloadRef};
use crate::domain::{AppError, AppResult};

pub struct KubeConnector;

#[async_trait]
impl ClusterConnector for KubeConnector {
    async fn connect(&self, settings: &Settings, id: &str, access: &Access) -> AppResult<Connection> {
        let (kc, info) = kubeconfig::find_context(settings, id)?;
        let kc = kubeconfig::single_context(&kc, &info.name, access)?;
        let opts = KubeConfigOptions { context: Some(info.name.clone()), ..Default::default() };
        let mut cfg = Config::from_custom_kubeconfig(kc, &opts)
            .await
            .map_err(|e| AppError::msg(crate::trf!("kubeconfig de '{}': {e}", "kubeconfig for '{}': {e}", info.name)))?;
        cfg.connect_timeout = Some(Duration::from_secs(15));
        cfg.read_timeout = None; // watches e logs ficam abertos
        cfg.headers.push((http::header::USER_AGENT, http::HeaderValue::from_static(concat!("lumen/", env!("CARGO_PKG_VERSION")))));
        let default_namespace = cfg.default_namespace.clone();
        Ok(Connection { api: Arc::new(KubeCluster { client: Client::try_from(cfg)? }), default_namespace })
    }
}

struct KubeCluster {
    client: Client,
}

impl KubeCluster {
    fn client(&self) -> Client {
        self.client.clone()
    }
}

/// Cada operação mora no módulo do seu assunto; aqui só entra o cliente.
#[async_trait]
impl ClusterApi for KubeCluster {
    async fn version(&self) -> AppResult<ServerVersion> {
        let v = self.client.apiserver_version().await?;
        Ok(ServerVersion { version: v.git_version, platform: v.platform })
    }
    async fn api_resources(&self) -> AppResult<Vec<DiscoveredResource>> {
        resources::api_resources(self.client()).await
    }
    async fn namespaces(&self, default_ns: &str) -> AppResult<Vec<String>> {
        resources::namespaces(self.client(), default_ns).await
    }
    async fn overview(&self) -> AppResult<Overview> {
        metrics::overview(self.client()).await
    }
    async fn node_usage(&self) -> AppResult<BTreeMap<String, Usage>> {
        metrics::node_usage(self.client()).await
    }
    async fn pod_usage(&self, ns: Option<&str>) -> AppResult<BTreeMap<String, Usage>> {
        metrics::pod_usage(self.client(), ns).await
    }

    async fn list(&self, r: &ResourceRef, ns: Option<&str>, selector: Option<&str>) -> AppResult<Vec<Value>> {
        resources::list(self.client(), r, ns, selector).await
    }
    async fn get(&self, r: &ResourceRef, ns: Option<&str>, name: &str) -> AppResult<Value> {
        resources::get(self.client(), r, ns, name).await
    }
    async fn get_yaml(&self, r: &ResourceRef, ns: Option<&str>, name: &str) -> AppResult<String> {
        resources::get_yaml(self.client(), r, ns, name).await
    }
    async fn replace_yaml(&self, r: &ResourceRef, ns: Option<&str>, name: &str, yaml: &str) -> AppResult<Value> {
        resources::replace_yaml(self.client(), r, ns, name, yaml).await
    }
    async fn apply_yaml(&self, yaml: &str, default_ns: &str, dry_run: bool) -> AppResult<Vec<ApplyResult>> {
        resources::apply_yaml(self.client(), yaml, default_ns, dry_run).await
    }
    async fn patch(&self, r: &ResourceRef, ns: Option<&str>, name: &str, patch: Value) -> AppResult<Value> {
        resources::merge_patch(self.client(), r, ns, name, patch).await
    }
    async fn delete(&self, r: &ResourceRef, ns: Option<&str>, name: &str, force: bool) -> AppResult<()> {
        resources::delete(self.client(), r, ns, name, force).await
    }
    async fn events_for(&self, ns: Option<&str>, uid: &str) -> AppResult<Vec<Value>> {
        resources::events_for(self.client(), ns, uid).await
    }

    async fn scale(&self, r: &ResourceRef, ns: &str, name: &str, replicas: i32) -> AppResult<()> {
        workloads::scale(self.client(), r, ns, name, replicas).await
    }
    async fn restart(&self, r: &ResourceRef, ns: &str, name: &str) -> AppResult<()> {
        workloads::restart(self.client(), r, ns, name).await
    }
    async fn cordon(&self, node: &str, unschedulable: bool) -> AppResult<()> {
        workloads::cordon(self.client(), node, unschedulable).await
    }
    async fn drain(&self, node: &str) -> AppResult<DrainReport> {
        workloads::drain(self.client(), node).await
    }
    async fn trigger_cronjob(&self, ns: &str, name: &str) -> AppResult<String> {
        workloads::trigger_cronjob(self.client(), ns, name).await
    }

    async fn watch(&self, id: &str, r: &ResourceRef, ns: Option<&str>, events: &dyn EventSink) {
        watch::run(self.client(), id, r, ns, events).await
    }
    async fn follow_logs(&self, id: &str, ns: &str, pod: &str, opts: &LogOptions, events: &dyn EventSink) {
        logs::follow(self.client(), id, ns, pod, opts, events).await
    }
    async fn fetch_logs(&self, ns: &str, pod: &str, opts: LogOptions) -> AppResult<String> {
        logs::fetch_all(self.client(), ns, pod, opts).await
    }

    async fn follow_workload_logs(&self, id: &str, w: &WorkloadRef, opts: &LogOptions, events: &dyn EventSink) {
        workload_logs::follow(self.client(), id, w, opts, events).await
    }
    async fn fetch_workload_logs(&self, w: &WorkloadRef, opts: LogOptions) -> AppResult<String> {
        workload_logs::fetch_all(self.client(), w, opts).await
    }

    async fn list_files(&self, t: &FileTarget) -> AppResult<Listing> {
        files::list(self.client(), t).await
    }
    async fn add_file_helper(&self, t: &FileTarget, image: &str) -> AppResult<String> {
        files::add_helper(self.client(), t, image).await
    }
    async fn download(&self, t: &FileTarget, local: &Path, dir: bool, progress: &(dyn Fn(u64) + Send + Sync)) -> AppResult<u64> {
        files::download(self.client(), t, local, dir, progress).await
    }
    async fn upload(&self, t: &FileTarget, local: &Path, progress: &(dyn Fn(u64) + Send + Sync)) -> AppResult<u64> {
        files::upload(self.client(), t, local, progress).await
    }

    async fn service_get(&self, service: &str, path: &str, params: &[(&str, String)]) -> AppResult<Value> {
        let (ns, name) = service.split_once('/').unwrap_or(("default", service));
        // "nome:porta" ou "https:nome:porta", como o servidor da API espera.
        let query = url::form_urlencoded::Serializer::new(String::new()).extend_pairs(params).finish();
        let uri = format!("/api/v1/namespaces/{ns}/services/{name}/proxy/{path}?{query}");
        let req = http::Request::get(uri).body(vec![]).map_err(|e| AppError::msg(e.to_string()))?;
        Ok(self.client.request(req).await?)
    }

    fn pod_shell(&self, shell: PodShell) -> Box<dyn Shell> {
        Box::new(exec::ContainerShell { client: self.client(), shell })
    }
    async fn node_shell(&self, node: &str, image: &str) -> AppResult<Box<dyn Shell>> {
        Ok(Box::new(exec::open_node(self.client(), node, image).await?))
    }
    async fn port_forward(&self, target: ForwardTarget, local_port: u16, counters: Arc<ForwardCounters>, cancel: CancellationToken) -> AppResult<u16> {
        port_forward::start(self.client(), target, local_port, counters, cancel).await
    }
}
