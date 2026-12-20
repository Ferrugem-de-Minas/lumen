//! Faz login SSO sem interface e grava a sessão num diretório de configuração
//! (usado para preparar a demonstração e as capturas de tela).
use lumen_lib::domain::settings::SsoProfile;
use lumen_lib::state::AppState;
use std::sync::Arc;

#[path = "support/browser.rs"]
mod e2e_browser;

#[tokio::main]
async fn main() {
    let cfg = std::path::PathBuf::from(std::env::var("CFG").expect("CFG"));
    let ca = std::env::var("CA").expect("CA");
    let ctx_id = std::env::var("CTX_ID").ok();
    let browser = e2e_browser::HeadlessBrowser { ca: ca.clone().into(), user: "albert".into(), pass: "Senha!123".into() };
    let app = AppState::build(&cfg, &cfg.join("cache"), Arc::new(browser), Arc::new(e2e_browser::Recorder::default()));
    let profile = SsoProfile {
        id: "keycloak-lumen".into(),
        name: "Keycloak corporativo".into(),
        issuer_url: "https://keycloak:8443/realms/lumen".into(),
        client_id: "kubernetes".into(),
        scopes: vec!["openid".into(), "profile".into(), "email".into(), "groups".into(), "offline_access".into()],
        ca_file: Some(ca.clone()),
        ..Default::default()
    };
    let p = profile.clone();
    app.settings
        .update(|s| {
            s.sso_profiles.retain(|x| x.id != p.id);
            s.sso_profiles.push(p.clone());
            if let Some(c) = &ctx_id {
                s.context_sso.insert(c.clone(), p.id.clone());
            }
        })
        .unwrap();
    let s = app.sso.login(&profile.id).await.unwrap();
    println!("logado: {:?}", s.user.map(|u| u.preferred_username));
}
