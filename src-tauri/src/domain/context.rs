//! Contextos de kubeconfig, como a interface os vê, e as opções do kubelogin.

use serde::Serialize;
use std::path::Path;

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
    fn kubelogin_yaml_roundtrips() {
        let y = kubelogin_user_yaml("https://kc/realms/r", "k8s", None, &["openid".into(), "email".into()], 8000);
        let v: serde_yaml::Value = serde_yaml::from_str(&y).unwrap();
        let args = &v[0]["user"]["exec"]["args"];
        assert_eq!(args[2].as_str().unwrap(), "--oidc-issuer-url=https://kc/realms/r");
        assert_eq!(args.as_sequence().unwrap().len(), 5);
    }
}
