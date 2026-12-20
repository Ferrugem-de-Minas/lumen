//! Port-forward para pods e services. Cada conexão TCP local abre um stream de
//! port-forward novo; para services, o pod é escolhido de novo a cada conexão,
//! então o forward sobrevive a um rollout (o kubectl não faz isso).

use crate::error::{AppError, AppResult};
use k8s_openapi::api::core::v1::{Pod, Service};
use k8s_openapi::apimachinery::pkg::util::intstr::IntOrString;
use kube::api::{Api, ListParams};
use kube::Client;
use parking_lot::Mutex;
use serde::Serialize;
use std::collections::HashMap;
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardInfo {
    pub id: String,
    pub context: String,
    pub namespace: String,
    pub kind: String,
    pub name: String,
    pub remote_port: u16,
    pub local_port: u16,
    pub url: String,
    pub connections: u64,
    pub last_error: Option<String>,
}

#[derive(Default)]
pub struct PortForwardManager {
    items: std::sync::Arc<Mutex<HashMap<String, (ForwardInfo, CancellationToken)>>>,
}

fn pod_ready(p: &Pod) -> bool {
    p.status
        .as_ref()
        .map(|s| {
            s.phase.as_deref() == Some("Running")
                && s.conditions.as_ref().map(|c| c.iter().any(|c| c.type_ == "Ready" && c.status == "True")).unwrap_or(false)
        })
        .unwrap_or(false)
        && p.metadata.deletion_timestamp.is_none()
}

/// Resolve o pod e a porta de destino (portado da lógica do `kubectl port-forward svc/x`).
async fn resolve_target(client: &Client, ns: &str, kind: &str, name: &str, port: u16) -> AppResult<(String, u16)> {
    let pods: Api<Pod> = Api::namespaced(client.clone(), ns);
    if kind.eq_ignore_ascii_case("pod") {
        return Ok((name.to_string(), port));
    }
    let svc: Service = Api::namespaced(client.clone(), ns).get(name).await?;
    let spec = svc.spec.ok_or_else(|| AppError::msg(crate::i18n::tr("Service sem spec", "Service has no spec")))?;
    let selector = spec.selector.unwrap_or_default();
    if selector.is_empty() {
        return Err(AppError::msg(crate::i18n::tr("Service sem selector: não há pod para encaminhar", "Service has no selector: there is no pod to forward to")));
    }
    let sel = selector.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join(",");
    let sp = spec.ports.unwrap_or_default().into_iter().find(|p| p.port as u16 == port);
    let list = pods.list(&ListParams::default().labels(&sel)).await?;
    let pod = list
        .items
        .iter()
        .find(|p| pod_ready(p))
        .or_else(|| list.items.first())
        .ok_or_else(|| AppError::msg(crate::i18n::tr("Nenhum pod atrás deste Service", "No pods behind this Service")))?;
    let target = match sp.and_then(|p| p.target_port) {
        Some(IntOrString::Int(i)) => i as u16,
        Some(IntOrString::String(named)) => pod
            .spec
            .as_ref()
            .and_then(|s| {
                s.containers.iter().flat_map(|c| c.ports.clone().unwrap_or_default()).find(|cp| cp.name.as_deref() == Some(named.as_str()))
            })
            .map(|cp| cp.container_port as u16)
            .ok_or_else(|| AppError::msg(crate::trf!("Porta nomeada '{named}' não existe no pod", "The named port '{named}' doesn't exist in the pod")))?,
        None => port,
    };
    Ok((pod.metadata.name.clone().unwrap_or_default(), target))
}

impl PortForwardManager {
    pub fn list(&self) -> Vec<ForwardInfo> {
        self.items.lock().values().map(|(i, _)| i.clone()).collect()
    }

    pub async fn start(
        &self,
        client: Client,
        context: String,
        ns: String,
        kind: String,
        name: String,
        port: u16,
        local_port: u16,
    ) -> AppResult<ForwardInfo> {
        // Valida antes de abrir a porta, para o erro aparecer na hora.
        resolve_target(&client, &ns, &kind, &name, port).await?;
        let listener = TcpListener::bind(("127.0.0.1", local_port))
            .await
            .map_err(|e| AppError::msg(crate::trf!("Porta local {local_port} indisponível: {e}", "Local port {local_port} unavailable: {e}")))?;
        let local = listener.local_addr()?.port();
        let id = uuid::Uuid::new_v4().to_string();
        let scheme = if [443, 8443, 6443].contains(&port) { "https" } else { "http" };
        let info = ForwardInfo {
            id: id.clone(),
            context,
            namespace: ns.clone(),
            kind: kind.clone(),
            name: name.clone(),
            remote_port: port,
            local_port: local,
            url: format!("{scheme}://localhost:{local}"),
            connections: 0,
            last_error: None,
        };
        let cancel = CancellationToken::new();
        self.items.lock().insert(id.clone(), (info.clone(), cancel.clone()));
        let items = self.items.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                let accepted = tokio::select! {
                    _ = cancel.cancelled() => break,
                    a = listener.accept() => a,
                };
                let Ok((mut sock, _)) = accepted else { continue };
                if let Some((i, _)) = items.lock().get_mut(&id) {
                    i.connections += 1;
                }
                let (client, ns, kind, name, id2, items2, cancel2) =
                    (client.clone(), ns.clone(), kind.clone(), name.clone(), id.clone(), items.clone(), cancel.clone());
                tokio::spawn(async move {
                    let r: AppResult<()> = async {
                        let (pod, target) = resolve_target(&client, &ns, &kind, &name, port).await?;
                        let pods: Api<Pod> = Api::namespaced(client, &ns);
                        let mut pf = pods.portforward(&pod, &[target]).await?;
                        let mut upstream = pf.take_stream(target).ok_or_else(|| AppError::msg(crate::i18n::tr("stream de port-forward indisponível", "port-forward stream unavailable")))?;
                        tokio::select! {
                            _ = tokio::io::copy_bidirectional(&mut sock, &mut upstream) => {}
                            _ = cancel2.cancelled() => {}
                        }
                        drop(upstream);
                        let _ = pf.join().await;
                        Ok(())
                    }
                    .await;
                    if let Err(e) = r {
                        if let Some((i, _)) = items2.lock().get_mut(&id2) {
                            i.last_error = Some(crate::error::message_of(&e));
                        }
                    }
                });
            }
        });
        Ok(info)
    }

    pub fn stop(&self, id: &str) {
        if let Some((_, c)) = self.items.lock().remove(id) {
            c.cancel();
        }
    }
}
