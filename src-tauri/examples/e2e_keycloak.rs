//! Teste ponta a ponta contra um Keycloak e um kube-apiserver reais.
//!
//! Faz o fluxo completo do app sem interface: importa o perfil SSO de um contexto
//! kubelogin, faz o login (o "navegador" aqui é um cliente HTTP que preenche o
//! formulário do Keycloak), conecta ao cluster com o id_token, lista e aplica
//! recursos, verifica a identidade vista pelo apiserver, força o refresh, e
//! confere o logout. Variáveis: E2E_DIR, E2E_ISSUER, E2E_USER, E2E_PASS.

use lumen_lib::domain::context::AuthKind;
use lumen_lib::domain::resource::ResourceRef;
use lumen_lib::domain::stream::WatchMsg;
use lumen_lib::state::AppState;
use std::sync::Arc;

#[path = "support/browser.rs"]
mod e2e_browser;
use e2e_browser::{HeadlessBrowser, Recorder};

#[tokio::main]
async fn main() {
    let dir = std::path::PathBuf::from(std::env::var("E2E_DIR").expect("E2E_DIR"));
    let issuer = std::env::var("E2E_ISSUER").unwrap_or_else(|_| "https://keycloak:8443/realms/lumen".into());
    let user = std::env::var("E2E_USER").unwrap_or_else(|_| "albert".into());
    let pass = std::env::var("E2E_PASS").unwrap_or_else(|_| "Senha!123".into());
    let work = tempfile::tempdir().unwrap();
    let kc_path = work.path().join("kubeconfig");
    std::fs::write(
        &kc_path,
        format!(
            "apiVersion: v1\nkind: Config\nclusters:\n- name: e2e\n  cluster:\n    server: https://127.0.0.1:6443\n    certificate-authority: {pki}/ca.crt\nusers:\n- name: oidc\n  user:\n    exec:\n      apiVersion: client.authentication.k8s.io/v1beta1\n      command: kubectl\n      args: [oidc-login, get-token, --oidc-issuer-url={issuer}, --oidc-client-id=kubernetes, --oidc-extra-scope=email, --oidc-extra-scope=groups]\ncontexts:\n- name: e2e-oidc\n  context: {{cluster: e2e, user: oidc, namespace: dev}}\ncurrent-context: e2e-oidc\n",
            pki = dir.join("pki").display()
        ),
    )
    .unwrap();
    unsafe { std::env::set_var("KUBECONFIG", &kc_path) };
    let cfg = work.path().join("config");
    let events = Arc::new(Recorder::default());
    let browser = HeadlessBrowser { ca: dir.join("ca.crt"), user: user.clone(), pass };
    let AppState { settings, contexts, sso, profiles, clusters, streams, .. } = AppState::build(&cfg, &cfg.join("tmp"), Arc::new(browser), events.clone());

    println!("1. descobrindo contextos");
    let ctxs = contexts.list();
    let ctx = ctxs.iter().find(|c| c.name == "e2e-oidc").expect("contexto e2e-oidc");
    match &ctx.auth {
        AuthKind::Exec { kubelogin: Some(k), plugin, .. } => println!("   ok: {plugin}, issuer {}, scopes {:?}", k.issuer_url, k.extra_scopes),
        other => panic!("auth inesperada: {other:?}"),
    }

    println!("2. importando o perfil SSO do kubelogin");
    let mut profile = profiles.import_kubelogin(&ctx.id).unwrap();
    profile.ca_file = Some(dir.join("ca.crt").display().to_string());
    let p2 = profile.clone();
    settings.update(|s| s.sso_profiles.iter_mut().for_each(|p| if p.id == p2.id { *p = p2.clone() })).unwrap();
    println!("   ok: {} -> contexto ligado", profile.name);

    println!("3. antes do login o cluster pede SSO");
    let st = clusters.connect(&ctx.id, true).await;
    assert_eq!(st.status, "sso_login_required", "{st:?}");
    println!("   ok: {}", st.message.unwrap_or_default());

    println!("4. login (authorization code + PKCE)");
    let s = sso.login(&profile.id).await.expect("login");
    let u = s.user.clone().unwrap();
    println!("   ok: {} <{}> grupos {:?}", u.preferred_username.unwrap_or_default(), u.email.unwrap_or_default(), u.groups.unwrap_or_default());
    assert!(s.logged_in);
    let token_file = sso.token_path(&profile.id);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&token_file).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "token precisa ser 0600");
        println!("   ok: token salvo com permissão 600");
    }

    println!("5. conectando ao cluster com o token do Keycloak");
    let st = clusters.connect(&ctx.id, true).await;
    assert_eq!(st.status, "connected", "{st:?}");
    println!("   ok: {} (ns padrão {:?})", st.version.unwrap_or_default(), st.default_namespace);

    let (tmp, _) = clusters.temp_kubeconfig(&ctx.id).await.unwrap();
    let client = kube::Client::try_from(
        kube::Config::from_custom_kubeconfig(kube::config::Kubeconfig::read_from(&tmp).unwrap(), &Default::default()).await.unwrap(),
    )
    .unwrap();
    let req = http::Request::post("/apis/authentication.k8s.io/v1/selfsubjectreviews")
        .header("content-type", "application/json")
        .body(br#"{"apiVersion":"authentication.k8s.io/v1","kind":"SelfSubjectReview"}"#.to_vec())
        .unwrap();
    let who: serde_json::Value = client.request(req).await.unwrap();
    println!("   apiserver vê: {} grupos {}", who["status"]["userInfo"]["username"], who["status"]["userInfo"]["groups"]);
    assert_eq!(who["status"]["userInfo"]["username"], format!("oidc:{user}"));

    println!("6. recursos");
    let api = clusters.api(&ctx.id).await.unwrap();
    let ns = api.namespaces("dev").await.unwrap();
    println!("   namespaces: {ns:?}");
    let deploy = ResourceRef { group: "apps".into(), version: "v1".into(), kind: "Deployment".into(), plural: "deployments".into(), namespaced: true };
    let list = api.list(&deploy, Some("dev"), None).await.unwrap();
    println!("   deployments em dev: {}", list.iter().map(|d| d["metadata"]["name"].as_str().unwrap_or("")).collect::<Vec<_>>().join(", "));
    api.scale(&deploy, "dev", "api", 2).await.unwrap();
    let d = api.get(&deploy, Some("dev"), "api").await.unwrap();
    assert_eq!(d["spec"]["replicas"], 2);
    println!("   ok: scale para 2");
    api.restart(&deploy, "dev", "api").await.unwrap();
    println!("   ok: rollout restart");
    let applied = api.apply_yaml("apiVersion: example.com/v1\nkind: Widget\nmetadata:\n  name: w1\nspec:\n  size: 3\n---\napiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: from-lumen\ndata:\n  a: b\n",
        "dev",
        false,
    )
    .await
    .unwrap();
    println!("   apply: {:?}", applied.iter().map(|a| format!("{}/{} ok={}", a.kind, a.name, a.ok)).collect::<Vec<_>>());
    assert!(applied.iter().all(|a| a.ok));
    let yaml = api.get_yaml(&ResourceRef { group: "".into(), version: "v1".into(), kind: "ConfigMap".into(), plural: "configmaps".into(), namespaced: true }, Some("dev"), "from-lumen").await.unwrap();
    let edited = yaml.replace("a: b", "a: editado");
    api.replace_yaml(&ResourceRef { group: "".into(), version: "v1".into(), kind: "ConfigMap".into(), plural: "configmaps".into(), namespaced: true }, Some("dev"), "from-lumen", &edited).await.unwrap();
    println!("   ok: edição de YAML com resourceVersion");
    let cj = api.trigger_cronjob("prod", "backup").await.unwrap();
    println!("   ok: CronJob disparado -> {cj}");
    let disc = api.api_resources().await.unwrap();
    assert!(disc.iter().any(|r| r.kind == "Widget"));
    println!("   ok: discovery achou {} tipos (inclui o CRD Widget)", disc.len());
    let ov = api.overview().await.unwrap();
    println!("   overview: {} nós, {} pods, fases {:?}, metrics {}", ov.nodes, ov.pods, ov.pod_phases, ov.metrics_available);

    println!("7. watch (kube-runtime) recebe a criação de um objeto");
    {
        let cm_ref = ResourceRef { group: "".into(), version: "v1".into(), kind: "ConfigMap".into(), plural: "configmaps".into(), namespaced: true };
        let watch = streams.start_watch("main", ctx.id.clone(), api.clone(), cm_ref, Some("dev".into()));
        let name = format!("watched-{}", chrono::Utc::now().timestamp());
        let seen = |wanted: &dyn Fn(&WatchMsg) -> bool| events.watch.lock().iter().any(wanted);
        let pause = || tokio::time::sleep(std::time::Duration::from_millis(100));
        let limit = std::time::Instant::now() + std::time::Duration::from_secs(20);
        while !seen(&|m| matches!(m, WatchMsg::ResetDone { .. })) {
            assert!(std::time::Instant::now() < limit, "a lista inicial não chegou");
            pause().await;
        }
        api.apply_yaml(&format!("apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: {name}\n"), "dev", false).await.unwrap();
        while !seen(&|m| matches!(m, WatchMsg::Batch { upserts, .. } if upserts.iter().any(|o| o["metadata"]["name"] == name.as_str()))) {
            assert!(std::time::Instant::now() < limit, "a criação não chegou");
            pause().await;
        }
        streams.stop_watch(&watch);
        println!("   ok: lista inicial e criação recebidas");
    }

    println!("8. kubeconfig temporário para kubectl/helm usa tokenFile");
    let (tmp, _) = clusters.temp_kubeconfig(&ctx.id).await.unwrap();
    let text = std::fs::read_to_string(&tmp).unwrap();
    assert!(text.contains("tokenFile") || text.contains("token-file"), "{text}");
    println!("   ok: {}", tmp.display());
    for (bin, args) in [("kubectl", vec!["get", "ns", "-o", "name"]), ("helm", vec!["list", "-A"])] {
        if let Ok(out) = std::process::Command::new(bin).args(&args).env("KUBECONFIG", &tmp).output() {
            let txt = String::from_utf8_lossy(&out.stdout);
            println!("   {bin} {}: {} ({})", args.join(" "), if out.status.success() { "ok" } else { "FALHOU" }, txt.lines().count());
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        }
    }

    println!("9. refresh do token (vida curta no realm de teste)");
    let before = std::fs::read_to_string(&token_file).unwrap();
    let exp = s.expires_at.unwrap();
    let wait = (exp - chrono::Utc::now().timestamp() - 25).max(0);
    println!("   esperando {wait}s até a margem de renovação…");
    tokio::time::sleep(std::time::Duration::from_secs(wait as u64)).await;
    sso.ensure_fresh(&profile.id).await.expect("refresh");
    let after = std::fs::read_to_string(&token_file).unwrap();
    assert_ne!(before, after, "o token devia ter sido renovado");
    let st = clusters.connect(&ctx.id, false).await;
    assert_eq!(st.status, "connected");
    println!("   ok: token renovado e cluster continua conectado");

    println!("10. logout encerra a sessão no Keycloak");
    sso.logout(&profile.id).await.unwrap();
    let st = clusters.connect(&ctx.id, true).await;
    assert_eq!(st.status, "sso_login_required", "{st:?}");
    assert!(!token_file.exists());
    println!("   ok: depois do logout o cluster volta a pedir login");
    println!("\nTUDO OK ({} eventos de SSO emitidos)", events.sso.lock().len());
}
