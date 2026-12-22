use std::collections::HashMap;
use std::sync::Arc;

use parking_lot::Mutex;
use tokio::sync::{mpsc, oneshot};
use tokio_util::sync::CancellationToken;

use super::ports::{EventSink, Shell, TerminalIo};
use super::stream_id;
use crate::domain::{AppError, AppResult};

type Tap = Arc<dyn Fn(&[u8]) + Send + Sync>;

struct Session {
    stdin: mpsc::UnboundedSender<Vec<u8>>,
    resize: mpsc::UnboundedSender<(u16, u16)>,
    cancel: CancellationToken,
}

/// Programas ligados a um terminal da interface, por id.
pub struct TerminalSessions {
    events: Arc<dyn EventSink>,
    sessions: Arc<Mutex<HashMap<String, Session>>>,
}

impl TerminalSessions {
    pub fn new(events: Arc<dyn EventSink>) -> Self {
        Self { events, sessions: Default::default() }
    }

    pub fn write(&self, id: &str, data: &str) -> AppResult<()> {
        let sessions = self.sessions.lock();
        let session = sessions.get(id).ok_or_else(|| AppError::msg(crate::i18n::tr("terminal fechado", "terminal closed")))?;
        let _ = session.stdin.send(data.as_bytes().to_vec());
        Ok(())
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) {
        if let Some(s) = self.sessions.lock().get(id) {
            let _ = s.resize.send((cols, rows));
        }
    }

    pub fn close(&self, id: &str) {
        if let Some(s) = self.sessions.lock().remove(id) {
            s.cancel.cancel();
        }
    }

    /// Fecha os terminais de uma janela que não existe mais.
    pub fn close_window(&self, window: &str) {
        let prefix = format!("{window}/");
        self.sessions.lock().retain(|id, s| {
            let mine = id.starts_with(&prefix);
            if mine {
                s.cancel.cancel();
            }
            !mine
        });
    }

    /// Roda `shell`. `tap` também recebe o que ele escrever. O fim chega pelo canal devolvido.
    pub fn start(&self, window: &str, shell: Box<dyn Shell>, tap: Option<Tap>) -> (String, oneshot::Receiver<AppResult<()>>) {
        let id = stream_id(window);
        let (stdin, input) = mpsc::unbounded_channel();
        let (resize_tx, resize) = mpsc::unbounded_channel();
        let (done, finished) = oneshot::channel();
        let cancel = CancellationToken::new();
        self.sessions.lock().insert(id.clone(), Session { stdin, resize: resize_tx, cancel: cancel.clone() });

        let (tid, events, sessions) = (id.clone(), self.events.clone(), self.sessions.clone());
        tokio::spawn(async move {
            let (out_id, out) = (tid.clone(), events.clone());
            let output = Arc::new(move |bytes: &[u8]| {
                if let Some(tap) = &tap {
                    tap(bytes);
                }
                out.terminal_data(&out_id, bytes);
            });
            let result = shell.run(TerminalIo { input, resize, cancel, output }).await;
            sessions.lock().remove(&tid);
            events.terminal_exit(&tid, result.as_ref().err().map(|e| e.to_string()));
            let _ = done.send(result);
        });
        (id, finished)
    }
}
