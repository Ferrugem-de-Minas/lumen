//! Ajustes do malloc da glibc. Cada thread do tokio ganha uma arena própria, e o
//! que é liberado depois de uma lista grande fica retido nelas em vez de voltar
//! ao sistema. Em outras plataformas estas funções não fazem nada.

#[cfg(all(target_os = "linux", target_env = "gnu"))]
mod imp {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Duration;

    pub fn configure() {
        // SAFETY: mallopt só altera parâmetros do alocador.
        unsafe {
            libc::mallopt(libc::M_ARENA_MAX, 2);
            // Fixa também o limite de mmap: sem isto a glibc o aumenta sozinha e
            // os buffers grandes passam a ficar nas arenas.
            libc::mallopt(libc::M_MMAP_THRESHOLD, 256 * 1024);
            libc::mallopt(libc::M_TRIM_THRESHOLD, 512 * 1024);
        }
    }

    static PENDING: AtomicBool = AtomicBool::new(false);

    /// Precisa ser chamada dentro do runtime do tokio.
    pub fn trim_soon() {
        if PENDING.swap(true, Ordering::AcqRel) {
            return;
        }
        tokio::spawn(async {
            // Espera os eventos já emitidos serem entregues e liberados, e junta pedidos próximos.
            tokio::time::sleep(Duration::from_secs(2)).await;
            PENDING.store(false, Ordering::Release);
            // SAFETY: malloc_trim é thread-safe.
            let _ = tokio::task::spawn_blocking(|| unsafe { libc::malloc_trim(0) }).await;
        });
    }
}

#[cfg(not(all(target_os = "linux", target_env = "gnu")))]
mod imp {
    pub fn configure() {}
    pub fn trim_soon() {}
}

/// Chamar no início do processo, antes de criar threads.
pub use imp::configure;
/// Agenda a devolução da memória livre ao sistema, depois de uma lista grande.
pub use imp::trim_soon;
