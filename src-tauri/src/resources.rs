//! Operações genéricas sobre qualquer recurso (inclusive CRDs) via DynamicObject.

use crate::error::{AppError, AppResult};
use futures::{StreamExt, TryStreamExt};
use kube::api::{Api, DeleteParams, DynamicObject, ListParams, Patch, PatchParams, PostParams, PropagationPolicy};
use kube::core::{ApiResource, GroupVersionKind};
use kube::discovery::{Discovery, Scope};
use kube::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const FIELD_MANAGER: &str = "lumen";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceRef {
    pub group: String,
    pub version: String,
    pub kind: String,
    pub plural: String,
    pub namespaced: bool,
}

impl ResourceRef {
    pub fn api_resource(&self) -> ApiResource {
        let gvk = GroupVersionKind::gvk(&self.group, &self.version, &self.kind);
        ApiResource::from_gvk_with_plural(&gvk, &self.plural)
    }
}

pub fn api(client: Client, r: &ResourceRef, ns: Option<&str>) -> Api<DynamicObject> {
    let ar = r.api_resource();
    match (r.namespaced, ns) {
        (true, Some(ns)) if !ns.is_empty() => Api::namespaced_with(client, ns, &ar),
        _ => Api::all_with(client, &ar),
    }
}

/// Remove campos que só pesam na interface (managedFields).
pub fn slim(mut v: Value) -> Value {
    if let Some(meta) = v.get_mut("metadata").and_then(|m| m.as_object_mut()) {
        meta.remove("managedFields");
    }
    v
}

pub fn to_value(o: &DynamicObject, r: &ResourceRef) -> Value {
    let mut v = serde_json::to_value(o).unwrap_or(Value::Null);
    if let Some(obj) = v.as_object_mut() {
        obj.entry("apiVersion").or_insert(json!(r.api_resource().api_version));
        obj.entry("kind").or_insert(json!(r.kind));
    }
    slim(v)
}

pub async fn list(client: Client, r: &ResourceRef, ns: Option<&str>, selector: Option<&str>) -> AppResult<Vec<Value>> {
    let mut lp = ListParams::default();
    if let Some(s) = selector.filter(|s| !s.is_empty()) {
        lp = lp.labels(s);
    }
    let items = api(client, r, ns).list(&lp).await?;
    Ok(items.items.iter().map(|o| to_value(o, r)).collect())
}

pub async fn get(client: Client, r: &ResourceRef, ns: Option<&str>, name: &str) -> AppResult<Value> {
    let o = api(client, r, ns).get(name).await?;
    Ok(to_value(&o, r))
}

pub async fn get_yaml(client: Client, r: &ResourceRef, ns: Option<&str>, name: &str) -> AppResult<String> {
    let v = get(client, r, ns, name).await?;
    Ok(serde_yaml::to_string(&v)?)
}

/// Salva um objeto editado (PUT com resourceVersion: detecta conflito como o kubectl edit).
pub async fn replace_yaml(client: Client, r: &ResourceRef, ns: Option<&str>, name: &str, yaml: &str) -> AppResult<Value> {
    let obj: DynamicObject = serde_yaml::from_str(yaml)?;
    if obj.metadata.name.as_deref() != Some(name) {
        return Err(AppError::msg("O nome do objeto no YAML não pode mudar ao editar"));
    }
    let out = api(client, r, ns).replace(name, &PostParams { field_manager: Some(FIELD_MANAGER.into()), ..Default::default() }, &obj).await?;
    Ok(to_value(&out, r))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyResult {
    pub kind: String,
    pub name: String,
    pub namespace: Option<String>,
    pub ok: bool,
    pub message: Option<String>,
}

/// Aplica um ou vários documentos YAML com server-side apply (como `kubectl apply --server-side`).
pub async fn apply_yaml(client: Client, yaml: &str, default_ns: &str) -> AppResult<Vec<ApplyResult>> {
    let discovery = Discovery::new(client.clone()).run().await?;
    let mut docs: Vec<serde_yaml::Value> = vec![];
    for doc in serde_yaml::Deserializer::from_str(yaml) {
        let v: serde_yaml::Value = serde::Deserialize::deserialize(doc)?;
        if !v.is_null() {
            docs.push(v);
        }
    }
    let mut out = vec![];
    for v in docs {
        let obj: DynamicObject = serde_yaml::from_value(v)?;
        let tm = obj.types.clone().ok_or_else(|| AppError::msg("Documento sem apiVersion/kind"))?;
        let name = obj.metadata.name.clone().unwrap_or_default();
        let (group, version) = match tm.api_version.split_once('/') {
            Some((g, v)) => (g.to_string(), v.to_string()),
            None => (String::new(), tm.api_version.clone()),
        };
        let gvk = GroupVersionKind::gvk(&group, &version, &tm.kind);
        let mut res = ApplyResult { kind: tm.kind.clone(), name: name.clone(), namespace: None, ok: false, message: None };
        let Some((ar, caps)) = discovery.resolve_gvk(&gvk) else {
            res.message = Some(format!("Tipo {}/{} não existe no cluster", tm.api_version, tm.kind));
            out.push(res);
            continue;
        };
        let api: Api<DynamicObject> = if caps.scope == Scope::Namespaced {
            let ns = obj.metadata.namespace.clone().unwrap_or_else(|| default_ns.to_string());
            res.namespace = Some(ns.clone());
            Api::namespaced_with(client.clone(), &ns, &ar)
        } else {
            Api::all_with(client.clone(), &ar)
        };
        let pp = PatchParams::apply(FIELD_MANAGER).force();
        match api.patch(&name, &pp, &Patch::Apply(&obj)).await {
            Ok(_) => res.ok = true,
            Err(e) => res.message = Some(crate::error::message_of(&AppError::from(e))),
        }
        out.push(res);
    }
    Ok(out)
}

pub async fn delete(client: Client, r: &ResourceRef, ns: Option<&str>, name: &str, force: bool) -> AppResult<()> {
    let mut dp = DeleteParams { propagation_policy: Some(PropagationPolicy::Background), ..Default::default() };
    if force {
        dp.grace_period_seconds = Some(0);
    }
    api(client, r, ns).delete(name, &dp).await?;
    Ok(())
}

pub async fn merge_patch(client: Client, r: &ResourceRef, ns: Option<&str>, name: &str, patch: Value) -> AppResult<Value> {
    let pp = PatchParams { field_manager: Some(FIELD_MANAGER.into()), ..Default::default() };
    let out = api(client, r, ns).patch(name, &pp, &Patch::Merge(&patch)).await?;
    Ok(to_value(&out, r))
}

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

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DrainReport {
    pub evicted: Vec<String>,
    pub skipped: Vec<String>,
    pub failed: Vec<String>,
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
            Err(e) => report.failed.push(format!("{id}: {}", crate::error::message_of(&AppError::from(e)))),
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

pub async fn events_for(client: Client, ns: Option<&str>, uid: &str) -> AppResult<Vec<Value>> {
    use k8s_openapi::api::core::v1::Event;
    let api: Api<Event> = match ns {
        Some(n) if !n.is_empty() => Api::namespaced(client, n),
        _ => Api::all(client),
    };
    let list = api.list(&ListParams::default().fields(&format!("involvedObject.uid={uid}"))).await?;
    Ok(list.items.into_iter().map(|e| slim(serde_json::to_value(e).unwrap_or_default())).collect())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredResource {
    pub group: String,
    pub version: String,
    pub kind: String,
    pub plural: String,
    pub namespaced: bool,
    pub verbs: Vec<String>,
}

pub async fn api_resources(client: Client) -> AppResult<Vec<DiscoveredResource>> {
    let d = match Discovery::new(client.clone()).run_aggregated().await {
        Ok(d) => d,
        Err(_) => Discovery::new(client).run().await?,
    };
    let mut out = vec![];
    for g in d.groups() {
        for (ar, caps) in g.recommended_resources() {
            out.push(DiscoveredResource {
                group: ar.group.clone(),
                version: ar.version.clone(),
                kind: ar.kind.clone(),
                plural: ar.plural.clone(),
                namespaced: caps.scope == Scope::Namespaced,
                verbs: caps.operations.clone(),
            });
        }
    }
    Ok(out)
}

/// Lista namespaces; se o usuário não pode listar (RBAC), devolve o namespace padrão do contexto.
pub async fn namespaces(client: Client, default_ns: &str) -> AppResult<Vec<String>> {
    use k8s_openapi::api::core::v1::Namespace;
    match Api::<Namespace>::all(client).list(&ListParams::default()).await {
        Ok(l) => Ok(l.items.into_iter().filter_map(|n| n.metadata.name).collect()),
        Err(kube::Error::Api(s)) if s.code == 403 => Ok(vec![default_ns.to_string()]),
        Err(e) => Err(e.into()),
    }
}

#[allow(dead_code)]
pub async fn stream_all<T>(s: impl futures::Stream<Item = Result<T, kube::Error>>) -> AppResult<Vec<T>> {
    Ok(s.try_collect().await?)
}
