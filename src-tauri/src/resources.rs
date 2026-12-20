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

/// Versão enxuta para as tabelas, com o que as colunas (src/catalog.tsx) e as
/// ações (src/objectActions.tsx) leem. O painel de detalhes busca o objeto inteiro.
/// Uma coluna nova que leia outro campo precisa liberá-lo aqui.
pub fn to_row(mut o: DynamicObject, r: &ResourceRef) -> Value {
    o.metadata.managed_fields = None;
    if let Some(a) = &mut o.metadata.annotations {
        a.retain(|k, _| k == "storageclass.kubernetes.io/is-default-class");
    }
    let d = &mut o.data;
    match (r.group.as_str(), r.kind.as_str()) {
        ("", "Pod") => {
            if let Some(spec) = d.get_mut("spec") {
                keep(spec, &["nodeName", "containers", "initContainers"]);
                for k in ["containers", "initContainers"] {
                    each(spec, k, |c| keep(c, &["name"]));
                }
            }
            if let Some(st) = d.get_mut("status") {
                keep(st, &["phase", "reason", "containerStatuses", "initContainerStatuses"]);
                for k in ["containerStatuses", "initContainerStatuses"] {
                    each(st, k, |c| {
                        keep(c, &["name", "ready", "restartCount", "state"]);
                        for s in c.get_mut("state").and_then(Value::as_object_mut).into_iter().flat_map(|m| m.values_mut()) {
                            keep(s, &["reason", "exitCode"]);
                        }
                    });
                }
            }
        }
        ("apps", _) | ("batch", "Job") => {
            // O DaemonSet mostra o nodeSelector do template.
            if let Some(t) = d.pointer_mut("/spec/template") {
                keep(t, &["spec"]);
                if let Some(s) = t.get_mut("spec") {
                    keep(s, &["nodeSelector"]);
                }
            }
        }
        ("batch", "CronJob") => {
            if let Some(spec) = d.get_mut("spec").and_then(Value::as_object_mut) {
                spec.remove("jobTemplate");
            }
        }
        ("", "Node") => {
            if let Some(st) = d.get_mut("status").and_then(Value::as_object_mut) {
                st.remove("images");
            }
        }
        // Só os nomes das chaves aparecem na tabela.
        ("", "ConfigMap" | "Secret") => {
            if let Some(m) = d.as_object_mut() {
                m.remove("binaryData");
            }
            for v in d.get_mut("data").and_then(Value::as_object_mut).into_iter().flat_map(|m| m.values_mut()) {
                *v = Value::Null;
            }
        }
        ("apiextensions.k8s.io", _) => {
            if let Some(spec) = d.get_mut("spec") {
                each(spec, "versions", |v| keep(v, &["name", "storage"]));
            }
        }
        _ => {}
    }
    to_value(&o, r)
}

fn keep(v: &mut Value, keys: &[&str]) {
    if let Some(m) = v.as_object_mut() {
        m.retain(|k, _| keys.contains(&k.as_str()));
    }
}

fn each(v: &mut Value, key: &str, f: impl FnMut(&mut Value)) {
    if let Some(a) = v.get_mut(key).and_then(Value::as_array_mut) {
        a.iter_mut().for_each(f);
    }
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
        return Err(AppError::msg(crate::i18n::tr("O nome do objeto no YAML não pode mudar ao editar", "The object name in the YAML can't change while editing")));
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
    /// Só na simulação: o documento pedido, o recurso de agora e como ele ficaria.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub doc: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after: Option<String>,
}

/// O recurso sem o que o cluster preenche sozinho, para comparar duas versões.
fn comparable(o: &DynamicObject) -> AppResult<String> {
    let mut v = slim(serde_json::to_value(o).unwrap_or(Value::Null));
    if let Some(obj) = v.as_object_mut() {
        obj.remove("status");
        if let Some(meta) = obj.get_mut("metadata").and_then(Value::as_object_mut) {
            for k in ["resourceVersion", "uid", "generation", "creationTimestamp", "selfLink"] {
                meta.remove(k);
            }
            if let Some(a) = meta.get_mut("annotations").and_then(Value::as_object_mut) {
                // Cópia inteira do recurso, que traria os valores dos Secrets.
                a.remove("kubectl.kubernetes.io/last-applied-configuration");
            }
        }
    }
    Ok(serde_yaml::to_string(&v)?)
}

/// Aplica um ou vários documentos YAML com server-side apply (como `kubectl apply --server-side`).
/// Com `dry_run`, o cluster só calcula o resultado e nada é gravado.
pub async fn apply_yaml(client: Client, yaml: &str, default_ns: &str, dry_run: bool) -> AppResult<Vec<ApplyResult>> {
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
        let doc = if dry_run { Some(serde_yaml::to_string(&v)?) } else { None };
        let obj: DynamicObject = serde_yaml::from_value(v)?;
        let tm = obj.types.clone().ok_or_else(|| AppError::msg(crate::i18n::tr("Documento sem apiVersion/kind", "Document without apiVersion/kind")))?;
        let name = obj.metadata.name.clone().unwrap_or_default();
        let (group, version) = match tm.api_version.split_once('/') {
            Some((g, v)) => (g.to_string(), v.to_string()),
            None => (String::new(), tm.api_version.clone()),
        };
        let gvk = GroupVersionKind::gvk(&group, &version, &tm.kind);
        let mut res = ApplyResult { kind: tm.kind.clone(), name: name.clone(), namespace: None, ok: false, message: None, doc, before: None, after: None };
        let Some((ar, caps)) = discovery.resolve_gvk(&gvk) else {
            res.message = Some(crate::trf!("Tipo {}/{} não existe no cluster", "The type {}/{} doesn't exist in the cluster", tm.api_version, tm.kind));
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
        let mut pp = PatchParams::apply(FIELD_MANAGER).force();
        if dry_run {
            pp = pp.dry_run();
            match api.get_opt(&name).await {
                Ok(o) => res.before = o.as_ref().map(comparable).transpose()?,
                Err(e) => {
                    res.message = Some(crate::error::message_of(&AppError::from(e)));
                    out.push(res);
                    continue;
                }
            }
        }
        match api.patch(&name, &pp, &Patch::Apply(&obj)).await {
            Ok(o) => {
                res.ok = true;
                if dry_run {
                    res.after = Some(comparable(&o)?);
                }
            }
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

#[cfg(test)]
mod tests {
    use super::*;

    fn row(group: &str, kind: &str, obj: Value) -> Value {
        let r = ResourceRef { group: group.into(), version: "v1".into(), kind: kind.into(), plural: "x".into(), namespaced: true };
        to_row(serde_json::from_value(obj).unwrap(), &r)
    }

    #[test]
    fn comparable_leaves_out_what_the_cluster_fills_in() {
        let o: DynamicObject = serde_json::from_value(json!({
            "apiVersion": "v1", "kind": "Secret",
            "metadata": {"name": "s", "uid": "u", "resourceVersion": "9", "generation": 2, "creationTimestamp": "2026-01-01T00:00:00Z",
                "managedFields": [{"manager": "m"}], "annotations": {"a": "b", "kubectl.kubernetes.io/last-applied-configuration": "segredo"}},
            "data": {"k": "dg=="}, "status": {"x": 1}
        })).unwrap();
        let v: Value = serde_yaml::from_str(&comparable(&o).unwrap()).unwrap();
        assert_eq!(v, json!({"apiVersion": "v1", "kind": "Secret", "metadata": {"name": "s", "annotations": {"a": "b"}}, "data": {"k": "dg=="}}));
    }

    #[test]
    fn pod_row_keeps_what_the_table_reads() {
        let v = row("", "Pod", json!({
            "metadata": {"name": "p", "uid": "u", "labels": {"app": "x"}, "annotations": {"grande": "..."}, "managedFields": [{"manager": "m"}]},
            "spec": {"nodeName": "n1", "volumes": [{"name": "v"}], "containers": [{"name": "c", "image": "i", "env": [{"name": "A"}]}]},
            "status": {"phase": "Running", "podIP": "1.1.1.1", "containerStatuses": [
                {"name": "c", "ready": true, "restartCount": 3, "image": "i", "state": {"running": {"startedAt": "t"}}},
                {"name": "d", "ready": false, "restartCount": 0, "state": {"waiting": {"reason": "CrashLoopBackOff", "message": "longa"}}}]}
        }));
        assert_eq!(v["kind"], "Pod");
        assert_eq!(v["metadata"]["labels"]["app"], "x");
        assert!(v["metadata"].get("managedFields").is_none());
        assert!(v["metadata"]["annotations"].get("grande").is_none());
        assert_eq!(v["spec"], json!({"nodeName": "n1", "containers": [{"name": "c"}]}));
        assert_eq!(v["status"], json!({"phase": "Running", "containerStatuses": [
            {"name": "c", "ready": true, "restartCount": 3, "state": {"running": {}}},
            {"name": "d", "ready": false, "restartCount": 0, "state": {"waiting": {"reason": "CrashLoopBackOff"}}}]}));
    }

    #[test]
    fn secret_row_has_keys_without_values() {
        let v = row("", "Secret", json!({"metadata": {"name": "s"}, "type": "Opaque", "data": {"senha": "eA=="}}));
        assert_eq!(v["data"], json!({"senha": null}));
        assert_eq!(v["type"], "Opaque");
    }

    #[test]
    fn workload_and_custom_rows() {
        let v = row("apps", "DaemonSet", json!({"metadata": {"name": "d"}, "spec": {"replicas": 2, "template": {"metadata": {}, "spec": {"nodeSelector": {"a": "b"}, "containers": []}}}, "status": {"numberReady": 1}}));
        assert_eq!(v["spec"], json!({"replicas": 2, "template": {"spec": {"nodeSelector": {"a": "b"}}}}));
        assert_eq!(v["status"]["numberReady"], 1);
        // Tipo de outro grupo com o mesmo nome não é tocado.
        let spec = json!({"containers": [{"image": "i"}]});
        assert_eq!(row("exemplo.io", "Pod", json!({"metadata": {"name": "p"}, "spec": spec}))["spec"], spec);
    }
}
