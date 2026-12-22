use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde::Serialize;
use tauri::{AppHandle, Emitter, EventTarget};

use crate::application::ports::{BrowserOpener, EventSink};
use crate::application::window_of;
use crate::domain::files::TransferMsg;
use crate::domain::prompt::PromptMsg;
use crate::domain::sso::SsoStatus;
use crate::domain::stream::{LogMsg, WatchMsg};

/// Leva os avisos dos serviços até a interface, como eventos do Tauri.
pub struct TauriEvents(pub AppHandle);

#[derive(Serialize, Clone)]
struct TerminalData<'a> {
    id: &'a str,
    data: String,
}

#[derive(Serialize, Clone)]
struct TerminalExit<'a> {
    id: &'a str,
    message: Option<String>,
}

impl TauriEvents {
    /// Só para a janela que pediu: as outras guardariam à toa mensagens que não são delas.
    fn send(&self, id: &str, event: &str, payload: impl Serialize + Clone) {
        let _ = match window_of(id) {
            Some(window) => self.0.emit_to(EventTarget::webview_window(window), event, payload),
            None => self.0.emit(event, payload),
        };
    }
}

impl EventSink for TauriEvents {
    fn watch(&self, msg: WatchMsg) {
        let id = match &msg {
            WatchMsg::ResetChunk { id, .. } | WatchMsg::ResetDone { id } | WatchMsg::Batch { id, .. } | WatchMsg::Error { id, .. } => id.clone(),
        };
        self.send(&id, "lumen://watch", msg);
    }
    fn logs(&self, msg: LogMsg) {
        self.send(&msg.id.clone(), "lumen://logs", msg);
    }
    fn terminal_data(&self, id: &str, bytes: &[u8]) {
        self.send(id, "lumen://term", TerminalData { id, data: B64.encode(bytes) });
    }
    fn terminal_exit(&self, id: &str, message: Option<String>) {
        self.send(id, "lumen://term-exit", TerminalExit { id, message });
    }
    fn sso(&self, status: SsoStatus) {
        let _ = self.0.emit("lumen://sso", status);
    }
    fn prompt(&self, msg: PromptMsg) {
        let _ = self.0.emit("lumen://prompt", msg);
    }
    fn transfer(&self, msg: TransferMsg) {
        self.send(&msg.id.clone(), "lumen://transfer", msg);
    }
}

pub struct SystemBrowser;

impl BrowserOpener for SystemBrowser {
    fn open(&self, url: &str) -> Result<(), String> {
        tauri_plugin_opener::open_url(url, None::<&str>).map_err(|e| e.to_string())
    }
}
