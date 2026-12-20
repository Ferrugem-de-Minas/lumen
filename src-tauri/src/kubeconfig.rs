//! Descoberta de kubeconfigs e contextos.
//!
//! Como no Lens, cada contexto de cada arquivo vira um "cluster" do catálogo, com
//! um id estável derivado do caminho do arquivo e do nome do contexto. Arquivos
//! não são mesclados entre si (cada um é carregado isolado), o que evita que um
//! usuário de um arquivo sobrescreva outro com o mesmo nome.

use crate::error::{AppError, AppResult};
use crate::settings::Settings;
use crate::util::{short_hash, write_private};
use kube::config::{AuthInfo, Kubeconfig};
use serde::Serialize;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KubeloginOidc {
    pub issuer_url: String,
    pub client_id: String,
    pub client_secret: Option<String>,
    pub extra_scopes: Vec<String>,
    pub listen_port: Option<u16>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum AuthKind {
    /// Plugin exec (kubelogin/oidc-login, aws, gke-gcloud-auth-plugin, azure kubelogin...).
    #[serde(rename_all = "camelCase")]
    Exec { command: String, plugin: String, kubelogin: Option<KubeloginOidc> },
    /// auth-provider oidc legado (id-token + refresh-token no kubeconfig).
    #[serde(rename_all = "camelCase")]
    OidcAuthProvider { issuer_url: Option<String>, client_id: Option<String> },
    AuthProvider { name: String },
    Token,
    TokenFile,
    ClientCertificate,
    Basic,
    None,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextInfo {
    pub id: String,
    pub name: String,
    pub file: String,
    pub cluster: String,
    pub server: Option<String>,
    pub user: Option<String>,
    pub namespace: Option<String>,
    pub auth: AuthKind,
    pub error: Option<String>,
    pub alias: Option<String>,
    pub color: Option<String>,
    pub pinned: bool,
    pub sso_profile: Option<String>,
    pub is_current: bool,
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

/// Extrai as opções OIDC dos argumentos do kubelogin (int128/kubelogin),
/// tanto `kubectl oidc-login get-token ...` quanto `kubelogin get-token ...`.
pub fn parse_kubelogin_args(command: &str, args: &[String]) -> Option<KubeloginOidc> {
    let cmd = Path::new(command).file_name()?.to_str()?.to_string();
    let joined = args.iter().any(|a| a == "oidc-login") || cmd.contains("oidc-login") || cmd == "kubelogin";
    if !joined {
        return None;
    }
    let mut issuer = None;
    let mut client_id = None;
    let mut secret = None;
    let mut scopes = vec![];
    let mut port = None;
    const VALUE_FLAGS: [&str; 5] =
        ["--oidc-issuer-url", "--oidc-client-id", "--oidc-client-secret", "--oidc-extra-scope", "--listen-address"];
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        let (key, val, step) = match a.split_once('=') {
            Some((k, v)) => (k.to_string(), Some(v.to_string()), 1),
            None if VALUE_FLAGS.contains(&a.as_str()) => (a.clone(), args.get(i + 1).cloned(), 2),
            None => (a.clone(), None, 1),
        };
        match key.as_str() {
            "--oidc-issuer-url" => issuer = val,
            "--oidc-client-id" => client_id = val,
            "--oidc-client-secret" => secret = val,
            "--oidc-extra-scope" => {
                if let Some(v) = &val {
                    scopes.extend(v.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()))
                }
            }
            "--listen-address" => {
                port = val.as_ref().and_then(|v| v.rsplit(':').next()).and_then(|p| p.parse().ok())
            }
            _ => {}
        }
        i += step;
    }
    Some(KubeloginOidc {
        issuer_url: issuer?,
        client_id: client_id?,
        client_secret: secret,
        extra_scopes: scopes,
        listen_port: port,
    })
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
/// Se `sso_token_file` vier, o usuário passa a autenticar pelo token do SSO.
pub fn single_context(kc: &Kubeconfig, context: &str, sso_token_file: Option<&Path>) -> AppResult<Kubeconfig> {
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
    if let Some(token_file) = sso_token_file {
        let name = inner.user.clone().unwrap_or_else(|| "lumen-sso".into());
        out.auth_infos = vec![kube::config::NamedAuthInfo {
            name: name.clone(),
            auth_info: Some(AuthInfo { token_file: Some(token_file.display().to_string()), ..Default::default() }),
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

pub fn write_temp_kubeconfig(dir: &Path, id: &str, kc: &Kubeconfig) -> AppResult<PathBuf> {
    let path = dir.join(format!("{id}.yaml"));
    let yaml = serde_yaml::to_string(kc)?;
    write_private(&path, yaml.as_bytes())?;
    Ok(path)
}

/// Gera o trecho `users:` compatível com kubelogin para um perfil SSO, para quem
/// quiser usar o mesmo login fora do app (kubectl, CI local).
pub fn kubelogin_user_yaml(issuer: &str, client_id: &str, secret: Option<&str>, scopes: &[String], port: u16) -> String {
    let mut args = vec![
        "oidc-login".to_string(),
        "get-token".to_string(),
        format!("--oidc-issuer-url={issuer}"),
        format!("--oidc-client-id={client_id}"),
    ];
    if let Some(s) = secret {
        args.push(format!("--oidc-client-secret={s}"));
    }
    for s in scopes.iter().filter(|s| s.as_str() != "openid") {
        args.push(format!("--oidc-extra-scope={s}"));
    }
    if port != 8000 {
        args.push(format!("--listen-address=127.0.0.1:{port}"));
    }
    let mut y = String::from("- name: oidc\n  user:\n    exec:\n      apiVersion: client.authentication.k8s.io/v1beta1\n      command: kubectl\n      interactiveMode: IfAvailable\n      args:\n");
    for a in args {
        y.push_str(&format!("      - {}\n", serde_yaml::to_string(&a).unwrap_or(a).trim()));
    }
    y
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_kubectl_oidc_login() {
        let args: Vec<String> = [
            "oidc-login",
            "get-token",
            "--oidc-issuer-url=https://kc.example.com/realms/infra",
            "--oidc-client-id",
            "kubernetes",
            "--oidc-extra-scope=email,groups",
            "--oidc-extra-scope",
            "offline_access",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let k = parse_kubelogin_args("kubectl", &args).unwrap();
        assert_eq!(k.issuer_url, "https://kc.example.com/realms/infra");
        assert_eq!(k.client_id, "kubernetes");
        assert_eq!(k.extra_scopes, vec!["email", "groups", "offline_access"]);
    }

    #[test]
    fn ignores_azure_kubelogin() {
        let args: Vec<String> = ["get-token", "--login", "azurecli", "--server-id", "x"].iter().map(|s| s.to_string()).collect();
        assert!(parse_kubelogin_args("kubelogin", &args).is_none());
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

    #[test]
    fn kubelogin_yaml_roundtrips() {
        let y = kubelogin_user_yaml("https://kc/realms/r", "k8s", None, &["openid".into(), "email".into()], 8000);
        let v: serde_yaml::Value = serde_yaml::from_str(&y).unwrap();
        let args = &v[0]["user"]["exec"]["args"];
        assert_eq!(args[2].as_str().unwrap(), "--oidc-issuer-url=https://kc/realms/r");
        assert_eq!(args.as_sequence().unwrap().len(), 5);
    }
}
