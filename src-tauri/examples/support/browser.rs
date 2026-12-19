//! "Navegador" de teste: preenche o formulário de login do Keycloak.
use std::sync::Arc;

pub fn headless_browser(ca: std::path::PathBuf, user: String, pass: String) -> Arc<dyn Fn(&str) -> Result<(), String> + Send + Sync> {
    Arc::new(move |url: &str| {
        let (url, ca, user, pass) = (url.to_string(), ca.clone(), user.clone(), pass.clone());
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
    })
}

