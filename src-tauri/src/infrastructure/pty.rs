//! Um processo do computador ligado a um terminal (PTY).

use crate::application::ports::{Shell, TerminalIo};
use crate::domain::{AppError, AppResult};
use async_trait::async_trait;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use std::io::{Read, Write};
use std::time::{Duration, Instant};

pub struct PtyShell {
    child: Box<dyn Child + Send + Sync>,
    master: Box<dyn MasterPty + Send>,
    reader: Box<dyn Read + Send>,
    writer: Box<dyn Write + Send>,
    check: bool,
}

/// Com `check`, terminar com erro ou ser fechado vira erro. Num terminal comum isso é normal.
pub fn spawn(cmd: CommandBuilder, check: bool) -> AppResult<PtyShell> {
    let pair = native_pty_system()
        .openpty(PtySize { rows: 30, cols: 120, pixel_width: 0, pixel_height: 0 })
        .map_err(|e| AppError::msg(format!("pty: {e}")))?;
    let child = pair.slave.spawn_command(cmd).map_err(|e| AppError::msg(format!("{e:#}")))?;
    drop(pair.slave);
    let reader = pair.master.try_clone_reader().map_err(|e| AppError::msg(e.to_string()))?;
    let writer = pair.master.take_writer().map_err(|e| AppError::msg(e.to_string()))?;
    Ok(PtyShell { child, master: pair.master, reader, writer, check })
}

#[async_trait]
impl Shell for PtyShell {
    async fn run(self: Box<Self>, io: TerminalIo) -> AppResult<()> {
        let Self { mut child, master, mut reader, mut writer, check } = *self;
        let TerminalIo { mut input, mut resize, cancel, output } = io;
        let reading = std::thread::spawn(move || {
            let mut buf = vec![0u8; 16 * 1024];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => output(&buf[..n]),
                }
            }
        });
        let wait = Duration::from_millis(if check { 80 } else { 300 });
        let mut tick = tokio::time::interval(wait);
        let result = loop {
            tokio::select! {
                _ = cancel.cancelled() => {
                    let _ = child.kill();
                    // Sem recolher o processo, ele fica como zumbi até o app fechar.
                    std::thread::spawn(move || child.wait());
                    break if check { Err(AppError::new("canceled", crate::i18n::tr("cancelado", "canceled"))) } else { Ok(()) };
                }
                Some(d) = input.recv() => { if writer.write_all(&d).is_err() { break Ok(()); } let _ = writer.flush(); }
                Some((cols, rows)) = resize.recv() => { let _ = master.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }); }
                _ = tick.tick() => {
                    if let Ok(Some(status)) = child.try_wait() {
                        break if check && !status.success() {
                            Err(AppError::msg(crate::trf!("terminou com o código {}", "ended with code {}", status.exit_code())))
                        } else {
                            Ok(())
                        };
                    }
                }
            }
        };
        // As últimas linhas costumam dizer o que deu errado: espera o terminal ser lido até o fim.
        let until = Instant::now() + Duration::from_millis(500);
        while !cancel.is_cancelled() && !reading.is_finished() && Instant::now() < until {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        result
    }
}
