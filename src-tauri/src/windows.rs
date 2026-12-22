//! Mais de uma janela, para ver clusters ou páginas lado a lado.
//!
//! A janela `main` guarda o que é um só no app: o monitor de pods, as ferramentas do
//! terminal e a bandeja. As outras fecham de verdade e levam junto só o que abriram.

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, Window, WindowEvent};

use crate::domain::{AppError, AppResult};
use crate::state::AppState;

pub const MAIN: &str = "main";

/// Abre outra janela, já num cluster e numa página se vierem. Devolve o nome dela.
#[tauri::command]
pub async fn window_open(app: AppHandle, context: Option<String>, view: Option<String>) -> AppResult<String> {
    let label = format!("w-{}", &uuid::Uuid::new_v4().to_string()[..8]);
    let mut hash = url::form_urlencoded::Serializer::new(String::new());
    if let Some(c) = context {
        hash.append_pair("context", &c);
    }
    if let Some(v) = view {
        hash.append_pair("view", &v);
    }
    // O endereço vai por um script: num caminho, o "#" seria escapado.
    let script = format!("window.__LUMEN_OPEN__ = {};", serde_json::to_string(&hash.finish())?);
    WebviewWindowBuilder::new(&app, &label, WebviewUrl::default())
        .title("Lumen")
        .inner_size(1280.0, 820.0)
        .min_inner_size(900.0, 560.0)
        .theme(Some(tauri::Theme::Dark))
        .initialization_script(&script)
        .build()
        .map_err(|e| AppError::msg(e.to_string()))?;
    Ok(label)
}

#[tauri::command]
pub fn window_list(app: AppHandle) -> Vec<String> {
    let mut all: Vec<String> = app.webview_windows().into_keys().collect();
    all.sort();
    all
}

#[tauri::command]
pub fn window_close(app: AppHandle, label: String) -> AppResult<()> {
    let w = app.get_webview_window(&label).filter(|_| label != MAIN);
    let w = w.ok_or_else(|| AppError::msg(crate::i18n::tr("janela não encontrada", "window not found")))?;
    w.destroy().map_err(|e| AppError::msg(e.to_string()))
}

pub fn on_window_event(window: &Window, event: &WindowEvent) {
    let app = window.app_handle();
    match event {
        WindowEvent::CloseRequested { api, .. } if window.label() == MAIN => {
            // Com outra janela aberta, a principal só se esconde: ela ainda faz o trabalho das duas.
            if crate::tray::keeps_running(app) || app.webview_windows().len() > 1 {
                api.prevent_close();
                let _ = window.hide();
            }
        }
        WindowEvent::Destroyed if window.label() != MAIN => {
            let st = app.state::<AppState>();
            st.streams.close_window(window.label());
            st.sessions.close_window(window.label());
            // Sem bandeja, uma principal escondida deixaria o app rodando sem nenhuma janela.
            let others = app.webview_windows().keys().any(|l| l != MAIN && l != window.label());
            let hidden = app.get_webview_window(MAIN).is_some_and(|m| !m.is_visible().unwrap_or(true));
            if !others && hidden && !crate::tray::keeps_running(app) {
                app.exit(0);
            }
        }
        _ => {}
    }
}

/// Conta às outras janelas que as preferências ou os clusters mudaram.
pub fn settings_changed(app: &AppHandle) {
    let _ = app.emit("lumen://settings", ());
}
