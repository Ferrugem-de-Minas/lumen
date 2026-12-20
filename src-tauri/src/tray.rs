//! Ícone na bandeja do sistema, como o Slack e as VPNs.
//!
//! Com a opção "fechar para a bandeja" ligada, fechar a janela só a esconde: o
//! Lumen continua rodando (monitor de pods, port-forwards, login SSO) e volta pelo
//! ícone, pelo menu dele ou abrindo o app de novo. "Sair" no menu fecha de vez.

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Window, WindowEvent};

use crate::i18n::tr;
use crate::state::AppState;

/// Marca que o ícone da bandeja foi criado. Sem ele, fechar a janela fecha o app,
/// para nunca esconder a janela sem ter como voltar a ela.
struct TrayReady;

pub fn start(app: &AppHandle) {
    // No Linux sem a libayatana-appindicator a criação entra em pânico; o app segue sem a bandeja.
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| build(app))) {
        Ok(Ok(())) => {
            app.manage(TrayReady);
        }
        Ok(Err(e)) => eprintln!("bandeja: {e}"),
        Err(_) => eprintln!("bandeja: indisponível neste sistema"),
    }
}

fn build(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", tr("Abrir o Lumen", "Open Lumen"), true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", tr("Sair", "Quit"), true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    let mut tray = TrayIconBuilder::with_id("lumen")
        .tooltip("Lumen")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            // No Linux o clique não chega; lá o menu faz esse papel.
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// Traz a janela de volta, na frente das outras.
pub fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main").or_else(|| app.webview_windows().into_values().next()) {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// Ao fechar a janela, esconde em vez de fechar quando a opção está ligada.
pub fn on_window_event(window: &Window, event: &WindowEvent) {
    let WindowEvent::CloseRequested { api, .. } = event else { return };
    let app = window.app_handle();
    let keep = app.try_state::<TrayReady>().is_some() && app.try_state::<AppState>().is_some_and(|st| st.settings.get().close_to_tray);
    if keep {
        api.prevent_close();
        let _ = window.hide();
    }
}
