//! Ponta a ponta contra um cluster de verdade, atrás de um bastion: logs de workload,
//! arquivos, túnel SSH, plugin de login com pergunta e histórico do Prometheus.
//! Uso: e2e_cluster <pasta com direct.yaml, ssh.yaml, sshpw.yaml, mfa.yaml, id e workloads no namespace demo>
use lumen_lib::application::ports::{BrowserOpener, EventSink};
use lumen_lib::application::transfer_service::Direction;
use lumen_lib::domain::files::{FileTarget, TransferMsg};
use lumen_lib::domain::metrics_source::{HistoryTarget, MetricsSource};
use lumen_lib::domain::prompt::PromptMsg;
use lumen_lib::domain::ssh::SshBastion;
use lumen_lib::domain::sso::SsoStatus;
use lumen_lib::domain::stream::{LogMsg, LogOptions, WatchMsg, WorkloadRef};
use lumen_lib::state::AppState;
use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

#[derive(Default)]
struct Recorder {
    logs: Mutex<Vec<LogMsg>>,
    term: Mutex<HashMap<String, String>>,
    prompts: Mutex<Vec<PromptMsg>>,
    transfers: Mutex<Vec<TransferMsg>>,
}

impl EventSink for Recorder {
    fn watch(&self, _: WatchMsg) {}
    fn logs(&self, m: LogMsg) {
        self.logs.lock().push(m);
    }
    fn terminal_data(&self, id: &str, b: &[u8]) {
        self.term.lock().entry(id.into()).or_default().push_str(&String::from_utf8_lossy(b));
    }
    fn terminal_exit(&self, _: &str, _: Option<String>) {}
    fn sso(&self, _: SsoStatus) {}
    fn prompt(&self, m: PromptMsg) {
        self.prompts.lock().push(m);
    }
    fn transfer(&self, m: TransferMsg) {
        self.transfers.lock().push(m);
    }
}

struct NoBrowser;
impl BrowserOpener for NoBrowser {
    fn open(&self, _: &str) -> Result<(), String> {
        Err("sem navegador".into())
    }
}

async fn until(what: &str, secs: u64, mut ok: impl FnMut() -> bool) {
    for _ in 0..secs * 10 {
        if ok() {
            println!("ok  {what}");
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("tempo esgotado: {what}");
}

/// Responde às perguntas como a pessoa faria.
fn answer(st: Arc<AppState>, rec: Arc<Recorder>) {
    tokio::spawn(async move {
        let mut done: HashMap<String, usize> = HashMap::new();
        loop {
            let open: Vec<String> = rec.prompts.lock().iter().filter(|p| p.open).map(|p| p.id.clone()).collect();
            for id in open {
                let text = rec.term.lock().get(&id).cloned().unwrap_or_default();
                let seen = done.entry(id.clone()).or_default();
                let new = &text[*seen..];
                let reply = if new.contains("(yes/no") { "yes\r" } else if new.contains("password:") { "s3cret-e2e\r" } else if new.contains("MFA code:") { "123456\r" } else { continue };
                *seen = text.len();
                let _ = st.sessions.write(&id, reply);
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    });
}

#[tokio::main]
async fn main() {
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    let dir = std::fs::canonicalize(std::env::args().nth(1).expect("pasta")).unwrap();
    let part = std::env::args().nth(2).unwrap_or_default();
    let tmp = tempfile::tempdir().unwrap();
    let rec = Arc::new(Recorder::default());
    let st = Arc::new(AppState::build(&tmp.path().join("cfg"), &tmp.path().join("cache"), Arc::new(NoBrowser), rec.clone()));
    for f in ["direct", "ssh", "sshpw", "mfa"] {
        st.contexts.add_path(dir.join(format!("{f}.yaml")).display().to_string()).unwrap();
    }
    let ids: HashMap<String, String> = st.contexts.list().into_iter().map(|c| (c.name, c.id)).collect();
    answer(st.clone(), rec.clone());
    match part.as_str() {
        "logs" => logs(&st, &rec, &ids["direct"], &dir).await,
        "files" => files(&st, &rec, &ids["direct"], tmp.path()).await,
        "access" => access(&st, &rec, &ids, &dir).await,
        "history" => history(&st, &ids["direct"]).await,
        p => panic!("parte desconhecida: {p}"),
    }
    println!("PASSOU {part}");
    std::process::exit(0);
}

fn kubectl(dir: &std::path::Path, args: &[&str]) {
    assert!(std::process::Command::new("kubectl").env("KUBECONFIG", dir.join("base.yaml")).args(args).status().unwrap().success());
}

async fn logs(st: &AppState, rec: &Recorder, id: &str, dir: &std::path::Path) {
    let api = st.clusters.api(id).await.unwrap();
    let w = WorkloadRef { namespace: "demo".into(), kind: "Deployment".into(), name: "api".into() };
    let opts = LogOptions { container: None, tail_lines: Some(5), previous: false, timestamps: false, since_seconds: None, follow: true };
    let s = st.streams.start_workload_logs("main", api.clone(), w.clone(), opts.clone());
    assert!(s.starts_with("main/"));
    let sources = || rec.logs.lock().last().and_then(|m| m.origin.clone()).map(|o| o.sources.len()).unwrap_or(0);
    until("os dois pods aparecem", 20, || sources() >= 2).await;
    kubectl(dir, &["-n", "demo", "rollout", "restart", "deploy/api"]);
    let all = |f: &dyn Fn(&str) -> bool| {
        let msgs = rec.logs.lock();
        let last = msgs.last().and_then(|m| m.origin.clone()).unwrap_or_default();
        let mut per: HashMap<usize, Vec<u64>> = HashMap::new();
        for m in msgs.iter() {
            let o = m.origin.as_ref().unwrap();
            for (i, l) in m.lines.iter().enumerate() {
                if let Some(n) = l.rsplit(' ').next().and_then(|n| n.parse().ok()) {
                    per.entry(o.from[i]).or_default().push(n);
                }
            }
        }
        let _ = f;
        (last, per)
    };
    until("os pods novos entram depois do redeploy", 60, || {
        let (o, per) = all(&|_| true);
        o.live == 2 && o.sources.len() >= 4 && per.values().filter(|v| v.len() > 2).count() >= 4
    })
    .await;
    let (_, per) = all(&|_| true);
    for (src, v) in per {
        assert!(v.windows(2).all(|w| w[1] == w[0] + 1), "linhas perdidas ou repetidas na origem {src}: {v:?}");
    }
    println!("ok  nenhuma linha repetida ou perdida");
    let text = api.fetch_workload_logs(&w, LogOptions { follow: false, ..opts.clone() }).await.unwrap();
    assert!(text.lines().count() >= 4 && text.contains("/app "), "{text}");
    let job = WorkloadRef { kind: "Job".into(), name: "once".into(), ..w };
    assert!(api.fetch_workload_logs(&job, opts).await.unwrap().contains("job-done"));
    st.streams.close_window("main");
    tokio::time::sleep(Duration::from_millis(400)).await;
    let n = rec.logs.lock().len();
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(n, rec.logs.lock().len(), "a janela fechou e os logs continuaram");
}

async fn copy(st: &AppState, rec: &Recorder, id: &str, t: &FileTarget, d: Direction) -> Result<u64, String> {
    let c = st.transfers.start("main", id, t.clone(), d).await.unwrap();
    loop {
        if let Some(m) = rec.transfers.lock().iter().find(|m| m.id == c && m.done) {
            return m.error.clone().map_or(Ok(m.bytes), Err);
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

async fn files(st: &AppState, rec: &Recorder, id: &str, tmp: &std::path::Path) {
    let api = st.clusters.api(id).await.unwrap();
    let pods = lumen_lib::domain::resource::ResourceRef { group: "".into(), version: "v1".into(), kind: "Pod".into(), plural: "pods".into(), namespaced: true };
    let list = api.list(&pods, Some("demo"), None).await.unwrap();
    let pod = list.iter().find(|p| p["metadata"]["labels"]["app"] == "api" && p["metadata"]["deletionTimestamp"].is_null() && p["status"]["phase"] == "Running").unwrap()["metadata"]["name"].as_str().unwrap().to_string();
    let t = |path: &str| FileTarget { namespace: "demo".into(), pod: pod.clone(), container: "app".into(), helper: None, path: path.into() };
    let l = st.transfers.list(id, &t("/link/../link")).await.unwrap();
    assert_eq!((l.path.as_str(), l.entries.len()), ("/data", 2), "{l:?}");
    println!("ok  lista seguindo links");
    assert_eq!(st.transfers.list(id, &t("/nope")).await.unwrap_err().code(), "not_found");

    let big = tmp.join("big ção.bin");
    let data: Vec<u8> = (0..60_000_000u32).map(|i| (i.wrapping_mul(2654435761) >> 13) as u8).collect();
    std::fs::write(&big, &data).unwrap();
    assert_eq!(copy(st, rec, id, &t("/data"), Direction::Upload { local: big.clone() }).await.unwrap(), data.len() as u64);
    let back = tmp.join("back.bin");
    copy(st, rec, id, &t("/data/big ção.bin"), Direction::Download { local: back.clone(), dir: false }).await.unwrap();
    assert!(std::fs::read(&back).unwrap() == data, "o arquivo voltou diferente");
    println!("ok  60 MB vão e voltam iguais");

    let folder = tmp.join("up");
    std::fs::create_dir_all(folder.join("x/y")).unwrap();
    std::fs::write(folder.join("x/y/z.txt"), "oi").unwrap();
    copy(st, rec, id, &t("/data/sub"), Direction::Upload { local: folder }).await.unwrap();
    let got = tmp.join("got");
    copy(st, rec, id, &t("/data/sub"), Direction::Download { local: got.clone(), dir: true }).await.unwrap();
    assert_eq!(std::fs::read_to_string(got.join("up/x/y/z.txt")).unwrap(), "oi");
    println!("ok  pastas vão e voltam");
    let e = copy(st, rec, id, &t("/proc"), Direction::Upload { local: back }).await.unwrap_err();
    println!("ok  envio recusado: {e}");
    let leftovers: Vec<_> = std::fs::read_dir(tmp).unwrap().flatten().filter(|f| f.file_name().to_string_lossy().ends_with(".part")).collect();
    assert!(leftovers.is_empty());

    let mut d = FileTarget { pod: "distroless".into(), container: "pause".into(), ..t("/") };
    assert_eq!(st.transfers.list(id, &d).await.unwrap_err().code(), "no_shell");
    d.helper = Some(st.transfers.add_helper(id, &d).await.unwrap());
    let l = st.transfers.list(id, &d).await.unwrap();
    assert!(l.path == "/" && l.entries.iter().any(|e| e.name == "pause"), "{l:?}");
    assert_eq!(st.transfers.add_helper(id, &d).await.unwrap(), d.helper.clone().unwrap(), "reaproveita o container");
    let bin = tmp.join("pause");
    copy(st, rec, id, &FileTarget { path: "/pause".into(), ..d.clone() }, Direction::Download { local: bin.clone(), dir: false }).await.unwrap();
    assert!(std::fs::read(bin).unwrap().starts_with(b"\x7fELF"));
    println!("ok  imagem sem shell, por container temporário");
}

async fn access(st: &AppState, rec: &Recorder, ids: &HashMap<String, String>, dir: &std::path::Path) {
    let (key, pw, mfa) = (&ids["viassh"], &ids["viasshpw"], &ids["mfa"]);
    let mut s = st.settings.get();
    let bastion = |user: &str, key: Option<String>| SshBastion { host: format!("{user}@127.0.0.1"), port: Some(12222), identity_file: key };
    s.context_ssh.insert(key.clone(), bastion("ops", Some(dir.join("id").display().to_string())));
    s.context_ssh.insert(pw.clone(), bastion("pwd", None));
    s.prompt_login.push(mfa.clone());
    st.clusters.save_settings(s).unwrap();
    let state = |s: &lumen_lib::domain::cluster::ClusterStatus| format!("{} {}", s.status, s.message.clone().unwrap_or_default());

    // Sem ninguém olhando, nada pergunta.
    for id in [pw, mfa] {
        let s = st.clusters.connect(id, false).await;
        assert_eq!(s.status, "auth_failed", "{}", state(&s));
    }
    assert!(rec.prompts.lock().is_empty(), "abriu uma janela sem ninguém pedir");
    println!("ok  em segundo plano ninguém é interrompido");
    for (name, id, asks) in [("senha do ssh e chave do servidor", pw, true), ("chave ssh, sem perguntas", key, false), ("código MFA do plugin", mfa, true)] {
        let before = rec.prompts.lock().len();
        let s = st.clusters.connect(id, true).await;
        assert_eq!(s.status, "connected", "{name}: {}", state(&s));
        assert_eq!(rec.prompts.lock().len() > before, asks, "{name}");
        let open: i32 = rec.prompts.lock().iter().map(|p| if p.open { 1 } else { -1 }).sum();
        assert_eq!(open, 0, "janela ficou aberta");
        println!("ok  {name}");
    }
    let (file, _) = st.clusters.temp_kubeconfig(key).await.unwrap();
    assert!(std::process::Command::new("kubectl").arg("--kubeconfig").arg(&file).args(["get", "ns", "demo"]).status().unwrap().success());
    println!("ok  kubectl passa pelo mesmo túnel");
    assert_eq!(st.clusters.connect(mfa, false).await.status, "connected", "o login vale para as próximas vezes");

    // O túnel caiu: o próximo uso reabre sozinho.
    let ours = format!("{}/known", dir.display());
    std::process::Command::new("pkill").args(["-f", &format!("{ours}.*ops@127.0.0.1")]).status().unwrap();
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(st.clusters.connect(key, false).await.status, "connected");
    println!("ok  o túnel reabre sozinho");
    st.clusters.disconnect(key);
    st.clusters.disconnect(pw);
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(!std::process::Command::new("pgrep").args(["-f", &format!("{ours}.*127.0.0.1$")]).status().unwrap().success(), "sobrou um ssh");
    println!("ok  desconectar fecha o ssh");
}

async fn history(st: &AppState, id: &str) {
    let mut s = st.settings.get();
    let inside = MetricsSource { url: "demo/prom:9090".into(), ..Default::default() };
    s.context_metrics.insert(id.into(), inside.clone());
    st.clusters.save_settings(s).unwrap();
    assert_eq!(st.history.check(id, &inside).await.unwrap(), 1);
    for t in [
        HistoryTarget::Workload { namespace: "demo".into(), kind: "Deployment".into(), name: "api".into() },
        HistoryTarget::Node { name: "lumen-k3s".into() },
        HistoryTarget::Cluster,
    ] {
        let r = st.history.range(id, &t, 3600).await.unwrap();
        let last = r.first().and_then(|s| s.samples.last()).unwrap_or_else(|| panic!("sem dados: {t:?}"));
        println!("ok  {t:?}: {} linhas, cpu {:.4}, memória {:.0}", r.len(), last.cpu, last.memory);
        assert!(last.memory > 0.0);
    }
    assert!(st.history.check(id, &MetricsSource { filter: "cluster=\"other\"".into(), ..inside }).await.unwrap() == 0);
    let bad = MetricsSource { url: "http://127.0.0.1:1".into(), ..Default::default() };
    println!("ok  endereço errado: {}", st.history.check(id, &bad).await.unwrap_err());
}
