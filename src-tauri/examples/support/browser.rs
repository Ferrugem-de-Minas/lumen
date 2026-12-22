//! "Navegador" de teste: preenche o formulário de login do Keycloak.
use lumen_lib::application::ports::{BrowserOpener, EventSink};
use lumen_lib::domain::files::TransferMsg;
use lumen_lib::domain::prompt::PromptMsg;
use lumen_lib::domain::sso::SsoStatus;
use lumen_lib::domain::stream::{LogMsg, WatchMsg};
use parking_lot::Mutex;

/// Guarda o que iria para a interface.
#[derive(Default)]
pub struct Recorder {
    pub sso: Mutex<Vec<bool>>,
    pub watch: Mutex<Vec<WatchMsg>>,
}

impl EventSink for Recorder {
    fn watch(&self, msg: WatchMsg) {
        self.watch.lock().push(msg);
    }
    fn logs(&self, _: LogMsg) {}
    fn terminal_data(&self, _: &str, _: &[u8]) {}
    fn terminal_exit(&self, _: &str, _: Option<String>) {}
    fn prompt(&self, _: PromptMsg) {}
    fn transfer(&self, _: TransferMsg) {}
    fn sso(&self, status: SsoStatus) {
        self.sso.lock().push(status.logged_in);
    }
}

pub struct HeadlessBrowser {
    pub ca: std::path::PathBuf,
    pub user: String,
    pub pass: String,
}

impl BrowserOpener for HeadlessBrowser {
    fn open(&self, url: &str) -> Result<(), String> {
        let (url, ca, user, pass) = (url.to_string(), self.ca.clone(), self.user.clone(), self.pass.clone());
        std::thread::spawn(move || {
            let rt = tokio::runtime::Runtime::new().unwrap();
            rt.block_on(async move {
                let pem = std::fs::read(&ca).unwrap();
                let http = reqwest::Client::builder()
                    .cookie_store(true)
                    .no_proxy()
                    .add_root_certificate(reqwest::Certificate::from_pem(&pem).unwrap())
                    .build()
                    .unwrap();
                let page = http.get(&url).send().await.unwrap().text().await.unwrap();
                let re = regex::Regex::new(r#"<form[^>]*id="kc-form-login"[^>]*action="([^"]+)""#).unwrap();
                let action = re.captures(&page).expect("formulário de login do Keycloak")[1].replace("&amp;", "&");
                println!("  navegador: formulário de login recebido");
                let resp = http
                    .post(&action)
                    .form(&[("username", user.as_str()), ("password", pass.as_str()), ("credentialId", "")])
                    .send()
                    .await
                    .unwrap();
                println!("  navegador: callback respondeu {}", resp.status());
            });
        });
        Ok(())
    }
}
