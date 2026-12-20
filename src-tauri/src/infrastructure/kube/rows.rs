//! Linhas enxutas para as tabelas da interface.

use super::resources::to_value;
use crate::domain::resource::ResourceRef;
use kube::api::DynamicObject;
use serde_json::Value;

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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn row(group: &str, kind: &str, obj: Value) -> Value {
        let r = ResourceRef { group: group.into(), version: "v1".into(), kind: kind.into(), plural: "x".into(), namespaced: true };
        to_row(serde_json::from_value(obj).unwrap(), &r)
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
