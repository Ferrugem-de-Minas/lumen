//! Port-forward para pods e services. Cada conexão TCP local abre um stream de
//! port-forward novo; para services, o pod é escolhido de novo a cada conexão,
//! então o forward sobrevive a um rollout (o kubectl não faz isso).

use crate::application::ports::ForwardCounters;
use crate::domain::forward::ForwardTarget;
use crate::domain::{AppError, AppResult};
use k8s_openapi::api::core::v1::{Pod, Service};
use k8s_openapi::apimachinery::pkg::util::intstr::IntOrString;
use kube::api::{Api, ListParams};
use kube::Client;
use std::sync::Arc;
use tokio::net::{TcpListener, TcpStream};
use tokio_util::sync::CancellationToken;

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
async fn resolve_target(client: &Client, target: &ForwardTarget) -> AppResult<(String, u16)> {
    let ForwardTarget { namespace: ns, kind, name, port } = target;
    let port = *port;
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

/// Abre a porta local e atende em segundo plano até ser cancelado. Devolve a porta aberta.
pub async fn start(client: Client, target: ForwardTarget, local_port: u16, counters: Arc<ForwardCounters>, cancel: CancellationToken) -> AppResult<u16> {
    // Valida antes de abrir a porta, para o erro aparecer na hora.
    resolve_target(&client, &target).await?;
    let listener = TcpListener::bind(("127.0.0.1", local_port))
        .await
        .map_err(|e| AppError::msg(crate::trf!("Porta local {local_port} indisponível: {e}", "Local port {local_port} unavailable: {e}")))?;
    let local = listener.local_addr()?.port();
    tokio::spawn(async move {
        loop {
            let accepted = tokio::select! {
                _ = cancel.cancelled() => break,
                a = listener.accept() => a,
            };
            let Ok((sock, _)) = accepted else { continue };
            counters.connected();
            let (client, target, counters, cancel) = (client.clone(), target.clone(), counters.clone(), cancel.clone());
            tokio::spawn(async move {
                if let Err(e) = serve(client, &target, sock, cancel).await {
                    counters.failed(e.to_string());
                }
            });
        }
    });
    Ok(local)
}

async fn serve(client: Client, target: &ForwardTarget, mut sock: TcpStream, cancel: CancellationToken) -> AppResult<()> {
    let (pod, port) = resolve_target(&client, target).await?;
    let pods: Api<Pod> = Api::namespaced(client, &target.namespace);
    let mut pf = pods.portforward(&pod, &[port]).await?;
    let mut upstream = pf.take_stream(port).ok_or_else(|| AppError::msg(crate::i18n::tr("stream de port-forward indisponível", "port-forward stream unavailable")))?;
    tokio::select! {
        _ = tokio::io::copy_bidirectional(&mut sock, &mut upstream) => {}
        _ = cancel.cancelled() => {}
    }
    drop(upstream);
    let _ = pf.join().await;
    Ok(())
}
