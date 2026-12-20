//! Servidor de callback em localhost para o fluxo authorization code (RFC 8252).
//! Usa a URI http://localhost:PORTA sem caminho, a mesma do kubelogin, para que
//! um cliente Keycloak já configurado para o kubelogin funcione igual.

use crate::error::{AppError, AppResult};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

pub struct CallbackResult {
    pub code: String,
}

pub async fn bind(port: u16) -> AppResult<Vec<TcpListener>> {
    let mut listeners = vec![];
    let mut last_err = None;
    for addr in [format!("127.0.0.1:{port}"), format!("[::1]:{port}")] {
        match TcpListener::bind(&addr).await {
            Ok(l) => listeners.push(l),
            Err(e) => last_err = Some(e),
        }
    }
    if listeners.is_empty() {
        return Err(AppError::msg(crate::trf!(
            "sso: a porta {port} do callback está ocupada ({}). Feche o kubelogin ou mude a porta no perfil.", "sso: the callback port {port} is in use ({}). Close kubelogin or change the port in the profile.",
            last_err.map(|e| e.to_string()).unwrap_or_default()
        )));
    }
    Ok(listeners)
}

fn page(title: &str, body: &str, ok: bool) -> String {
    let color = if ok { "#22c55e" } else { "#ef4444" };
    format!(
        r#"<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>{title}</title>
<style>body{{margin:0;height:100vh;display:grid;place-items:center;background:#0b0d12;color:#e6e8ee;font:15px system-ui,sans-serif}}
.c{{padding:40px 48px;border-radius:18px;background:#141821;border:1px solid #232a37;text-align:center;max-width:420px}}
.d{{width:14px;height:14px;border-radius:50%;background:{color};margin:0 auto 18px;box-shadow:0 0 24px {color}}}
h1{{font-size:20px;margin:0 0 8px}}p{{color:#9aa3b5;margin:0}}</style></head>
<body><div class="c"><div class="d"></div><h1>{title}</h1><p>{body}</p></div></body></html>"#
    )
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// Espera o navegador voltar com `code` e `state`. Ignora requisições sem esses
/// parâmetros (favicon, pré-carregamento) e recusa um `state` diferente.
pub async fn wait_for_code(listeners: Vec<TcpListener>, expected_state: String) -> AppResult<CallbackResult> {
    let (tx, mut rx) = tokio::sync::mpsc::channel::<AppResult<CallbackResult>>(1);
    let mut tasks = vec![];
    for l in listeners {
        let tx = tx.clone();
        let expected = expected_state.clone();
        tasks.push(tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = l.accept().await else { break };
                let mut buf = vec![0u8; 8192];
                let mut n = 0;
                while n < buf.len() {
                    match sock.read(&mut buf[n..]).await {
                        Ok(0) | Err(_) => break,
                        Ok(k) => {
                            n += k;
                            if buf[..n].windows(4).any(|w| w == b"\r\n\r\n") {
                                break;
                            }
                        }
                    }
                }
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                let target = req.split_whitespace().nth(1).unwrap_or("/").to_string();
                let url = url::Url::parse(&format!("http://localhost{target}")).ok();
                let params: std::collections::HashMap<String, String> =
                    url.map(|u| u.query_pairs().into_owned().collect()).unwrap_or_default();

                let (status, html, outcome) = if let Some(err) = params.get("error") {
                    let desc = params.get("error_description").cloned().unwrap_or_default();
                    (
                        "400 Bad Request",
                        page(crate::i18n::tr("Login recusado", "Login refused"), &html_escape(&format!("{err}: {desc}")), false),
                        Some(Err(AppError::msg(crate::trf!(
                            "sso: o provedor recusou o login: {err} {desc}{}", "sso: the provider refused the login: {err} {desc}{}",
                            if crate::sso::oidc::is_scope_error(err, &desc) {
                                crate::i18n::tr(". Algum escopo do perfil não está liberado no cliente do Keycloak (aba Client scopes); remova-o do perfil ou adicione-o no cliente", ". A scope in the profile is not allowed for the Keycloak client (Client scopes tab); remove it from the profile or add it to the client")
                            } else if err == "unauthorized_client" || desc.contains("redirect") {
                                crate::i18n::tr(". Confira o Client ID e se http://localhost:PORTA está em Valid redirect URIs no Keycloak", ". Check the Client ID and that http://localhost:PORT is in Valid redirect URIs in Keycloak")
                            } else {
                                ""
                            }
                        )))),
                    )
                } else if let (Some(code), Some(state)) = (params.get("code"), params.get("state")) {
                    if state != &expected {
                        ("400 Bad Request", page(crate::i18n::tr("Login inválido", "Invalid login"), crate::i18n::tr("O parâmetro state não confere. Tente de novo pelo app.", "The state parameter doesn't match. Try again from the app."), false), None)
                    } else {
                        (
                            "200 OK",
                            page(crate::i18n::tr("Login concluído", "Login complete"), crate::i18n::tr("Você já pode fechar esta aba e voltar para o Lumen.", "You can close this tab and go back to Lumen."), true),
                            Some(Ok(CallbackResult { code: code.clone() })),
                        )
                    }
                } else {
                    ("404 Not Found", page("Lumen", crate::i18n::tr("Aguardando o retorno do login…", "Waiting for the login callback…"), true), None)
                };
                let resp = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n{html}",
                    html.len()
                );
                let _ = sock.write_all(resp.as_bytes()).await;
                let _ = sock.shutdown().await;
                if let Some(o) = outcome {
                    let _ = tx.send(o).await;
                    break;
                }
            }
        }));
    }
    drop(tx);
    let res = rx.recv().await.unwrap_or_else(|| Err(AppError::msg(crate::i18n::tr("sso: o servidor de callback parou", "sso: the callback server stopped"))));
    for t in tasks {
        t.abort();
    }
    res
}
