use std::future::Future;
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use tokio::sync::oneshot;

use super::ports::{EventSink, Shell};
use super::{TerminalSessions, ALL_WINDOWS};
use crate::domain::prompt::{Asking, PromptKind, PromptMsg};
use crate::domain::{AppError, AppResult};

/// Um programa que escreve e termina logo não chega a abrir a janela.
const SETTLE: Duration = Duration::from_millis(700);
const LIMIT: Duration = Duration::from_secs(5 * 60);
const MAX_OUTPUT: usize = 8 * 1024;

/// Programa que ficou rodando depois de pronto (o túnel SSH).
pub struct Running {
    id: String,
    finished: oneshot::Receiver<AppResult<()>>,
}

impl Running {
    pub fn alive(&mut self) -> bool {
        matches!(self.finished.try_recv(), Err(oneshot::error::TryRecvError::Empty))
    }
}

/// Roda programas de login num terminal e mostra as perguntas deles numa janela do app.
pub struct PromptService {
    sessions: Arc<TerminalSessions>,
    events: Arc<dyn EventSink>,
}

impl PromptService {
    pub fn new(sessions: Arc<TerminalSessions>, events: Arc<dyn EventSink>) -> Self {
        Self { sessions, events }
    }

    pub fn stop(&self, running: &Running) {
        self.sessions.close(&running.id);
    }

    /// Volta quando `ready` termina, com o programa ainda rodando, ou quando ele acaba bem (`None`).
    pub async fn run(&self, context: &str, kind: PromptKind, title: String, shell: Box<dyn Shell>, asking: Asking, ready: impl Future<Output = ()> + Send) -> AppResult<Option<Running>> {
        let written = Arc::new(Mutex::new(Vec::<u8>::new()));
        let tap = {
            let written = written.clone();
            Arc::new(move |b: &[u8]| {
                let mut w = written.lock();
                w.extend_from_slice(b);
                let extra = w.len().saturating_sub(MAX_OUTPUT);
                w.drain(..extra);
            })
        };
        let (id, mut finished) = self.sessions.start(ALL_WINDOWS, shell, Some(tap));
        // Se quem pediu desistir no meio, o programa e a janela não podem ficar para trás.
        let mut guard = Guard { service: self, msg: PromptMsg { id: id.clone(), context: context.into(), kind, title, open: false }, shown: false, keep: false };
        let started = Instant::now();
        let mut first: Option<Instant> = None;
        let mut tick = tokio::time::interval(Duration::from_millis(100));
        tokio::pin!(ready);
        loop {
            tokio::select! {
                end = &mut finished => {
                    let output = plain(&written.lock());
                    return match end {
                        Ok(Ok(())) => Ok(None),
                        Ok(Err(e)) => Err(AppError::new("auth", if output.is_empty() { e.to_string() } else { output })),
                        Err(_) => Err(AppError::new("auth", output)),
                    };
                }
                _ = &mut ready => {
                    guard.keep = true;
                    return Ok(Some(Running { id, finished }));
                }
                _ = tick.tick() => {
                    if first.is_none() && !written.lock().is_empty() {
                        first = Some(Instant::now());
                    }
                    if asking != Asking::Never && !guard.shown && first.is_some_and(|f| f.elapsed() > SETTLE) {
                        if asking == Asking::GiveUp {
                            return Err(prompt_needed());
                        }
                        guard.show();
                    }
                    if started.elapsed() > LIMIT {
                        return Err(AppError::new("auth", crate::i18n::tr("Tempo esgotado esperando o login", "Timed out waiting for the login")));
                    }
                }
            }
        }
    }
}

pub fn prompt_needed() -> AppError {
    AppError::new("prompt_required", crate::i18n::tr("Este cluster precisa que você responda ao login. Clique em Entrar.", "This cluster needs you to answer its login. Click Log in."))
}

struct Guard<'a> {
    service: &'a PromptService,
    msg: PromptMsg,
    shown: bool,
    keep: bool,
}

impl Guard<'_> {
    fn show(&mut self) {
        self.shown = true;
        self.service.events.prompt(PromptMsg { open: true, ..self.msg.clone() });
    }
}

impl Drop for Guard<'_> {
    fn drop(&mut self) {
        if self.shown {
            self.service.events.prompt(self.msg.clone());
        }
        if !self.keep {
            self.service.sessions.close(&self.msg.id);
        }
    }
}

/// O texto sem cores nem retornos de carro, para caber numa mensagem de erro.
fn plain(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let mut out = String::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for c in chars.by_ref() {
                    if ('@'..='~').contains(&c) {
                        break;
                    }
                }
            }
        } else if c == '\n' || !c.is_control() {
            out.push(c);
        }
    }
    out.trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::super::ports::TerminalIo;
    use super::*;
    use crate::domain::files::TransferMsg;
    use crate::domain::sso::SsoStatus;
    use crate::domain::stream::{LogMsg, WatchMsg};

    #[derive(Default)]
    struct Windows(Mutex<Vec<(String, bool)>>);
    impl EventSink for Windows {
        fn watch(&self, _: WatchMsg) {}
        fn logs(&self, _: LogMsg) {}
        fn terminal_data(&self, _: &str, _: &[u8]) {}
        fn terminal_exit(&self, _: &str, _: Option<String>) {}
        fn sso(&self, _: SsoStatus) {}
        fn transfer(&self, _: TransferMsg) {}
        fn prompt(&self, m: PromptMsg) {
            self.0.lock().push((m.id, m.open));
        }
    }

    /// Pergunta um código e só aceita "42".
    struct Asks;
    #[async_trait::async_trait]
    impl Shell for Asks {
        async fn run(self: Box<Self>, mut io: TerminalIo) -> AppResult<()> {
            (io.output)(b"Code: ");
            tokio::select! {
                d = io.input.recv() => if d.as_deref() == Some(b"42") { Ok(()) } else { (io.output)(b"wrong"); Err(AppError::msg("1")) },
                _ = io.cancel.cancelled() => Err(AppError::new("canceled", "canceled")),
            }
        }
    }

    async fn ask(asking: Asking, reply: Option<&'static str>) -> (AppResult<bool>, Vec<bool>) {
        let events = Arc::new(Windows::default());
        let sessions = Arc::new(TerminalSessions::new(events.clone()));
        let service = PromptService::new(sessions.clone(), events.clone());
        let person = async {
            loop {
                tokio::time::sleep(Duration::from_millis(20)).await;
                let id = events.0.lock().first().map(|(id, _)| id.clone());
                if let Some(id) = id {
                    match reply {
                        Some(r) => sessions.write(&id, r).unwrap(),
                        None => sessions.close(&id),
                    }
                    std::future::pending::<()>().await;
                }
            }
        };
        let result = tokio::select! {
            r = service.run("c", PromptKind::Login, "t".into(), Box::new(Asks), asking, std::future::pending()) => r.map(|x| x.is_some()),
            _ = person => unreachable!(),
        };
        let windows = events.0.lock().iter().map(|(_, open)| *open).collect();
        (result, windows)
    }

    #[tokio::test]
    async fn a_question_opens_a_window_only_for_who_is_waiting() {
        let (background, right, wrong, closed) = tokio::join!(ask(Asking::GiveUp, None), ask(Asking::Show, Some("42")), ask(Asking::Show, Some("1")), ask(Asking::Show, None));
        assert_eq!((background.0.unwrap_err().code(), background.1), ("prompt_required", vec![]));
        assert_eq!((right.0.unwrap(), right.1), (false, vec![true, false]));
        assert_eq!((wrong.0.unwrap_err().message(), wrong.1), ("Code: wrong", vec![true, false]));
        assert!(closed.0.is_err() && closed.1 == [true, false]);
    }

    #[test]
    fn error_text_has_no_terminal_codes() {
        assert_eq!(plain(b"\x1b[31mPermission denied\x1b[0m\r\n"), "Permission denied");
    }
}
