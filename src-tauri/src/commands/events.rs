use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::application::ports::{BrowserOpener, EventSink};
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

impl EventSink for TauriEvents {
    fn watch(&self, msg: WatchMsg) {
        let _ = self.0.emit("lumen://watch", msg);
    }
    fn logs(&self, msg: LogMsg) {
        let _ = self.0.emit("lumen://logs", msg);
    }
    fn terminal_data(&self, id: &str, bytes: &[u8]) {
        let _ = self.0.emit("lumen://term", TerminalData { id, data: B64.encode(bytes) });
    }
    fn terminal_exit(&self, id: &str, message: Option<String>) {
        let _ = self.0.emit("lumen://term-exit", TerminalExit { id, message });
    }
    fn sso(&self, status: SsoStatus) {
        let _ = self.0.emit("lumen://sso", status);
    }
}

pub struct SystemBrowser;

impl BrowserOpener for SystemBrowser {
    fn open(&self, url: &str) -> Result<(), String> {
        tauri_plugin_opener::open_url(url, None::<&str>).map_err(|e| e.to_string())
    }
}
