//! Operações genéricas sobre qualquer recurso (inclusive CRDs) via DynamicObject.

use crate::domain::resource::{ApplyResult, DiscoveredResource, ResourceRef};
use crate::domain::{AppError, AppResult};
use kube::api::{Api, DeleteParams, DynamicObject, ListParams, Patch, PatchParams, PostParams, PropagationPolicy};
use kube::core::{ApiResource, GroupVersionKind};
use kube::discovery::{Discovery, Scope};
use kube::Client;
use serde_json::{json, Value};

pub const FIELD_MANAGER: &str = "lumen";

fn api_resource(r: &ResourceRef) -> ApiResource {
    let gvk = GroupVersionKind::gvk(&r.group, &r.version, &r.kind);
    ApiResource::from_gvk_with_plural(&gvk, &r.plural)
}

pub fn api(client: Client, r: &ResourceRef, ns: Option<&str>) -> Api<DynamicObject> {
    let ar = api_resource(r);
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
        obj.entry("apiVersion").or_insert(json!(api_resource(r).api_version));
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
        return Err(AppError::msg(crate::i18n::tr("O nome do objeto no YAML não pode mudar ao editar", "The object name in the YAML can't change while editing")));
    }
    let out = api(client, r, ns).replace(name, &PostParams { field_manager: Some(FIELD_MANAGER.into()), ..Default::default() }, &obj).await?;
    Ok(to_value(&out, r))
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
                    res.message = Some(AppError::from(e).to_string());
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
            Err(e) => res.message = Some(AppError::from(e).to_string()),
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

pub async fn events_for(client: Client, ns: Option<&str>, uid: &str) -> AppResult<Vec<Value>> {
    use k8s_openapi::api::core::v1::Event;
    let api: Api<Event> = match ns {
        Some(n) if !n.is_empty() => Api::namespaced(client, n),
        _ => Api::all(client),
    };
    let list = api.list(&ListParams::default().fields(&format!("involvedObject.uid={uid}"))).await?;
    Ok(list.items.into_iter().map(|e| slim(serde_json::to_value(e).unwrap_or_default())).collect())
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

#[cfg(test)]
mod tests {
    use super::*;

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
}
