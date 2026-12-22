//! Descoberta de kubeconfigs e contextos.
//!
//! Como no Lens, cada contexto de cada arquivo vira um "cluster" do catálogo, com
//! um id estável derivado do caminho do arquivo e do nome do contexto. Arquivos
//! não são mesclados entre si (cada um é carregado isolado), o que evita que um
//! usuário de um arquivo sobrescreva outro com o mesmo nome.

use super::persistence::write_private;
use crate::application::ports::{Access, KubeconfigStore};
use crate::domain::context::{parse_kubelogin_args, AuthKind, ContextInfo};
use crate::domain::settings::Settings;
use crate::domain::{AppError, AppResult};
use kube::config::{AuthInfo, Kubeconfig};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

pub fn short_hash(input: &str) -> String {
    let mut h = sha1_smol::Sha1::new();
    h.update(input.as_bytes());
    h.digest().to_string()[..12].to_string()
}

pub fn context_id(file: &Path, context: &str) -> String {
    short_hash(&format!("{}\0{}", file.display(), context))
}

fn home_kubeconfig() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".kube").join("config"))
}

/// Lista os arquivos de kubeconfig a considerar, sem repetição.
pub fn kubeconfig_files(settings: &Settings) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = vec![];
    let mut seen = BTreeSet::new();
    let mut push = |p: PathBuf| {
        let canon = std::fs::canonicalize(&p).unwrap_or(p);
        if canon.is_file() && seen.insert(canon.clone()) {
            out.push(canon);
        }
    };
    if let Ok(v) = std::env::var("KUBECONFIG") {
        for p in std::env::split_paths(&v) {
            if !p.as_os_str().is_empty() {
                push(p);
            }
        }
    }
    if let Some(p) = home_kubeconfig() {
        push(p);
    }
    for raw in &settings.kubeconfig_paths {
        let p = expand_home(raw);
        if p.is_dir() {
            if let Ok(rd) = std::fs::read_dir(&p) {
                let mut files: Vec<PathBuf> = rd
                    .flatten()
                    .map(|e| e.path())
                    .filter(|f| {
                        f.is_file()
                            && !f.file_name().and_then(|n| n.to_str()).map(|n| n.starts_with('.')).unwrap_or(true)
                    })
                    .collect();
                files.sort();
                files.into_iter().for_each(&mut push);
            }
        } else {
            push(p);
        }
    }
    out
}

pub fn expand_home(raw: &str) -> PathBuf {
    if let Some(rest) = raw.strip_prefix("~/") {
        if let Some(h) = dirs::home_dir() {
            return h.join(rest);
        }
    }
    PathBuf::from(raw)
}

pub fn classify_auth(user: Option<&AuthInfo>) -> AuthKind {
    let Some(u) = user else { return AuthKind::None };
    if let Some(exec) = &u.exec {
        let command = exec.command.clone().unwrap_or_default();
        let args = exec.args.clone().unwrap_or_default();
        let base = Path::new(&command).file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
        let kubelogin = parse_kubelogin_args(&command, &args);
        let plugin = if kubelogin.is_some() {
            "kubelogin (OIDC)".to_string()
        } else if base == "kubelogin" {
            "azure kubelogin".to_string()
        } else if base == "aws" || base == "aws-iam-authenticator" {
            "AWS IAM".to_string()
        } else if base == "gke-gcloud-auth-plugin" {
            "GKE".to_string()
        } else {
            base.clone()
        };
        return AuthKind::Exec { command, plugin, kubelogin };
    }
    if let Some(ap) = &u.auth_provider {
        if ap.name == "oidc" {
            return AuthKind::OidcAuthProvider {
                issuer_url: ap.config.get("idp-issuer-url").cloned(),
                client_id: ap.config.get("client-id").cloned(),
            };
        }
        return AuthKind::AuthProvider { name: ap.name.clone() };
    }
    if u.token.is_some() {
        return AuthKind::Token;
    }
    if u.token_file.is_some() {
        return AuthKind::TokenFile;
    }
    if u.client_certificate.is_some() || u.client_certificate_data.is_some() {
        return AuthKind::ClientCertificate;
    }
    if u.username.is_some() {
        return AuthKind::Basic;
    }
    AuthKind::None
}

/// Mesma validação que o Lens faz (`validateKubeConfig`): contexto, cluster e usuário precisam existir.
pub fn validate(kc: &Kubeconfig, context: &str) -> Result<(), String> {
    let ctx = kc
        .contexts
        .iter()
        .find(|c| c.name == context)
        .and_then(|c| c.context.as_ref())
        .ok_or_else(|| crate::trf!("Nenhum contexto válido '{context}' no kubeconfig", "No valid context '{context}' in the kubeconfig"))?;
    let cluster = kc
        .clusters
        .iter()
        .find(|c| c.name == ctx.cluster)
        .and_then(|c| c.cluster.as_ref())
        .ok_or_else(|| crate::trf!("Nenhum cluster válido para o contexto '{context}'", "No valid cluster for the context '{context}'"))?;
    if cluster.server.is_none() {
        return Err(crate::trf!("O cluster do contexto '{context}' não tem 'server'", "The cluster for the context '{context}' has no 'server'"));
    }
    if let Some(user) = &ctx.user {
        if !kc.auth_infos.iter().any(|u| &u.name == user) {
            return Err(crate::trf!("Nenhum usuário válido '{user}' para o contexto '{context}'", "No valid user '{user}' for the context '{context}'"));
        }
    }
    Ok(())
}

pub fn list_contexts(settings: &Settings) -> Vec<ContextInfo> {
    let mut out = vec![];
    for file in kubeconfig_files(settings) {
        match Kubeconfig::read_from(&file) {
            Ok(kc) => {
                for nc in &kc.contexts {
                    out.push(describe(&file, &kc, &nc.name, settings));
                }
            }
            Err(e) => tracing::warn!("kubeconfig inválido {}: {e}", file.display()),
        }
    }
    out
}

fn describe(file: &Path, kc: &Kubeconfig, name: &str, settings: &Settings) -> ContextInfo {
    let id = context_id(file, name);
    let ctx = kc.contexts.iter().find(|c| c.name == name).and_then(|c| c.context.clone());
    let cluster_name = ctx.as_ref().map(|c| c.cluster.clone()).unwrap_or_default();
    let server = kc
        .clusters
        .iter()
        .find(|c| c.name == cluster_name)
        .and_then(|c| c.cluster.as_ref())
        .and_then(|c| c.server.clone());
    let user = ctx.as_ref().and_then(|c| c.user.clone());
    let auth_info = user.as_ref().and_then(|u| kc.auth_infos.iter().find(|a| &a.name == u)).and_then(|a| a.auth_info.as_ref());
    ContextInfo {
        id: id.clone(),
        name: name.to_string(),
        file: file.display().to_string(),
        cluster: cluster_name,
        server,
        namespace: ctx.as_ref().and_then(|c| c.namespace.clone()),
        auth: classify_auth(auth_info),
        user,
        error: validate(kc, name).err(),
        alias: settings.context_alias.get(&id).cloned(),
        color: settings.context_color.get(&id).cloned(),
        pinned: settings.pinned_contexts.contains(&id),
        sso_profile: settings.context_sso.get(&id).cloned(),
        is_current: kc.current_context.as_deref() == Some(name),
    }
}

/// Carrega o kubeconfig e a descrição do contexto com esse id.
pub fn find_context(settings: &Settings, id: &str) -> AppResult<(Kubeconfig, ContextInfo)> {
    for file in kubeconfig_files(settings) {
        let Ok(kc) = Kubeconfig::read_from(&file) else { continue };
        if let Some(nc) = kc.contexts.iter().find(|c| context_id(&file, &c.name) == id) {
            let info = describe(&file, &kc, &nc.name.clone(), settings);
            return Ok((kc, info));
        }
    }
    Err(AppError::msg(crate::trf!("Contexto '{id}' não encontrado nos kubeconfigs", "Context '{id}' not found in the kubeconfigs")))
}

/// Reduz o kubeconfig a um único contexto (para kubectl, helm e o terminal local).
/// Uma credencial em `access` toma o lugar da do kubeconfig, e o proxy vale para o cluster.
pub fn single_context(kc: &Kubeconfig, context: &str, access: &Access) -> AppResult<Kubeconfig> {
    let ctx = kc
        .contexts
        .iter()
        .find(|c| c.name == context)
        .cloned()
        .ok_or_else(|| AppError::msg(crate::trf!("contexto {context} não existe", "the context {context} doesn't exist")))?;
    let inner = ctx.context.clone().ok_or_else(|| AppError::msg(crate::i18n::tr("contexto vazio", "empty context")))?;
    let mut out = Kubeconfig {
        clusters: kc.clusters.iter().filter(|c| c.name == inner.cluster).cloned().collect(),
        contexts: vec![ctx],
        current_context: Some(context.to_string()),
        api_version: Some("v1".into()),
        kind: Some("Config".into()),
        ..Default::default()
    };
    if let Some(proxy) = &access.proxy_url {
        for c in out.clusters.iter_mut().filter_map(|c| c.cluster.as_mut()) {
            c.proxy_url = Some(proxy.clone());
        }
    }
    if access.token_file.is_some() || access.certificate.is_some() {
        let text = |p: &PathBuf| p.display().to_string();
        let name = inner.user.clone().unwrap_or_else(|| "lumen-sso".into());
        out.auth_infos = vec![kube::config::NamedAuthInfo {
            name: name.clone(),
            auth_info: Some(AuthInfo {
                token_file: access.token_file.as_ref().map(text),
                client_certificate: access.certificate.as_ref().map(|(c, _)| text(c)),
                client_key: access.certificate.as_ref().map(|(_, k)| text(k)),
                ..Default::default()
            }),
            other: Default::default(),
        }];
        if let Some(c) = out.contexts[0].context.as_mut() {
            c.user = Some(name);
        }
    } else if let Some(u) = &inner.user {
        out.auth_infos = kc.auth_infos.iter().filter(|a| &a.name == u).cloned().collect();
    }
    Ok(out)
}

/// Os kubeconfigs colados ficam em `saved`; os temporários, para kubectl e helm, em `temp`.
pub struct KubeconfigFiles {
    saved: PathBuf,
    temp: PathBuf,
}

impl KubeconfigFiles {
    pub fn new(saved: PathBuf, temp: PathBuf) -> Self {
        Self { saved, temp }
    }
}

impl KubeconfigStore for KubeconfigFiles {
    fn files(&self, settings: &Settings) -> Vec<PathBuf> {
        kubeconfig_files(settings)
    }

    fn contexts(&self, settings: &Settings) -> Vec<ContextInfo> {
        list_contexts(settings)
    }

    fn find(&self, settings: &Settings, id: &str) -> AppResult<ContextInfo> {
        Ok(find_context(settings, id)?.1)
    }

    fn save_text(&self, name: &str, yaml: &str) -> AppResult<PathBuf> {
        let kc = Kubeconfig::from_yaml(yaml).map_err(|e| AppError::msg(crate::trf!("YAML inválido: {e}", "Invalid YAML: {e}")))?;
        if kc.contexts.is_empty() {
            return Err(AppError::msg(crate::i18n::tr("O kubeconfig não tem nenhum contexto", "The kubeconfig has no contexts")));
        }
        let safe: String = name.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' }).collect();
        let path = self.saved.join(format!("{}.yaml", if safe.is_empty() { "kubeconfig".into() } else { safe }));
        write_private(&path, yaml.as_bytes())?;
        Ok(path)
    }

    fn write_single(&self, settings: &Settings, id: &str, access: &Access) -> AppResult<PathBuf> {
        let (kc, info) = find_context(settings, id)?;
        let single = single_context(&kc, &info.name, access)?;
        let path = self.temp.join(format!("{id}.yaml"));
        write_private(&path, serde_yaml::to_string(&single)?.as_bytes())?;
        Ok(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_access_replaces_the_login_and_adds_the_proxy() {
        let kc = Kubeconfig::from_yaml(
            "apiVersion: v1\nkind: Config\nclusters:\n- name: c\n  cluster:\n    server: https://10.0.0.1:6443\ncontexts:\n- name: a\n  context:\n    cluster: c\n    user: u\nusers:\n- name: u\n  user:\n    exec:\n      command: aws\n",
        )
        .unwrap();
        let plain = single_context(&kc, "a", &Access::default()).unwrap();
        assert!(plain.auth_infos[0].auth_info.as_ref().unwrap().exec.is_some());
        let access = Access { token_file: Some("/t".into()), proxy_url: Some("socks5://127.0.0.1:1".into()), ..Default::default() };
        let one = single_context(&kc, "a", &access).unwrap();
        let user = one.auth_infos[0].auth_info.as_ref().unwrap();
        assert!(user.exec.is_none() && user.token_file.as_deref() == Some("/t"));
        assert_eq!(one.clusters[0].cluster.as_ref().unwrap().proxy_url.as_deref(), Some("socks5://127.0.0.1:1"));
    }

    #[test]
    fn validates_like_lens() {
        let kc = Kubeconfig::from_yaml(
            "apiVersion: v1\nkind: Config\nclusters:\n- name: c\n  cluster:\n    server: https://x\ncontexts:\n- name: a\n  context:\n    cluster: c\n    user: missing\n- name: b\n  context:\n    cluster: nope\nusers: []\n",
        )
        .unwrap();
        assert!(validate(&kc, "a").unwrap_err().contains("usuário"));
        assert!(validate(&kc, "b").unwrap_err().contains("cluster"));
        assert!(validate(&kc, "zzz").is_err());
    }
}
