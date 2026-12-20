//! Ações do dia a dia: escalar, reiniciar, drenar um nó e disparar um CronJob.

use super::resources::merge_patch;
use crate::domain::resource::{DrainReport, ResourceRef};
use crate::domain::{AppError, AppResult};
use futures::StreamExt;
use kube::api::{Api, ListParams, PostParams};
use kube::Client;
use serde_json::json;

pub async fn scale(client: Client, r: &ResourceRef, ns: &str, name: &str, replicas: i32) -> AppResult<()> {
    merge_patch(client, r, Some(ns), name, json!({"spec": {"replicas": replicas}})).await?;
    Ok(())
}

/// Igual ao `kubectl rollout restart`.
pub async fn restart(client: Client, r: &ResourceRef, ns: &str, name: &str) -> AppResult<()> {
    let now = chrono::Utc::now().to_rfc3339();
    merge_patch(
        client,
        r,
        Some(ns),
        name,
        json!({"spec": {"template": {"metadata": {"annotations": {"kubectl.kubernetes.io/restartedAt": now}}}}}),
    )
    .await?;
    Ok(())
}

fn nodes_ref() -> ResourceRef {
    ResourceRef { group: "".into(), version: "v1".into(), kind: "Node".into(), plural: "nodes".into(), namespaced: false }
}

pub async fn cordon(client: Client, node: &str, unschedulable: bool) -> AppResult<()> {
    merge_patch(client, &nodes_ref(), None, node, json!({"spec": {"unschedulable": unschedulable}})).await?;
    Ok(())
}

/// Como `kubectl drain --ignore-daemonsets --delete-emptydir-data`: cordon + evict.
pub async fn drain(client: Client, node: &str) -> AppResult<DrainReport> {
    use k8s_openapi::api::core::v1::Pod;
    cordon(client.clone(), node, true).await?;
    let pods: Api<Pod> = Api::all(client.clone());
    let list = pods.list(&ListParams::default().fields(&format!("spec.nodeName={node}"))).await?;
    let mut report = DrainReport { evicted: vec![], skipped: vec![], failed: vec![] };
    let mut work = vec![];
    for p in list.items {
        let ns = p.metadata.namespace.clone().unwrap_or_default();
        let name = p.metadata.name.clone().unwrap_or_default();
        let id = format!("{ns}/{name}");
        let owners = p.metadata.owner_references.clone().unwrap_or_default();
        let is_ds = owners.iter().any(|o| o.kind == "DaemonSet");
        let is_mirror = p.metadata.annotations.as_ref().map(|a| a.contains_key("kubernetes.io/config.mirror")).unwrap_or(false);
        let done = matches!(p.status.as_ref().and_then(|s| s.phase.as_deref()), Some("Succeeded") | Some("Failed"));
        if is_ds || is_mirror || done {
            report.skipped.push(id);
            continue;
        }
        let api: Api<Pod> = Api::namespaced(client.clone(), &ns);
        work.push(async move { (id, api.evict(&name, &Default::default()).await) });
    }
    let results: Vec<_> = futures::stream::iter(work).buffer_unordered(8).collect().await;
    for (id, r) in results {
        match r {
            Ok(_) => report.evicted.push(id),
            Err(e) => report.failed.push(format!("{id}: {}", AppError::from(e))),
        }
    }
    Ok(report)
}

/// Dispara um Job a partir de um CronJob (como `kubectl create job --from=cronjob/x`).
pub async fn trigger_cronjob(client: Client, ns: &str, name: &str) -> AppResult<String> {
    use k8s_openapi::api::batch::v1::{CronJob, Job};
    use k8s_openapi::apimachinery::pkg::apis::meta::v1::{ObjectMeta, OwnerReference};
    let cj: CronJob = Api::<CronJob>::namespaced(client.clone(), ns).get(name).await?;
    let tpl = cj.spec.job_template.clone();
    let suffix = chrono::Utc::now().format("%m%d%H%M%S");
    let job_name = format!("{}-manual-{suffix}", name.chars().take(40).collect::<String>());
    let mut annotations = tpl.metadata.as_ref().and_then(|m| m.annotations.clone()).unwrap_or_default();
    annotations.insert("cronjob.kubernetes.io/instantiate".into(), "manual".into());
    let job = Job {
        metadata: ObjectMeta {
            name: Some(job_name.clone()),
            namespace: Some(ns.into()),
            labels: tpl.metadata.as_ref().and_then(|m| m.labels.clone()),
            annotations: Some(annotations),
            owner_references: Some(vec![OwnerReference {
                api_version: "batch/v1".into(),
                kind: "CronJob".into(),
                name: name.into(),
                uid: cj.metadata.uid.clone().unwrap_or_default(),
                controller: Some(true),
                block_owner_deletion: None,
            }]),
            ..Default::default()
        },
        spec: tpl.spec,
        status: None,
    };
    Api::<Job>::namespaced(client, ns).create(&PostParams::default(), &job).await?;
    Ok(job_name)
}
