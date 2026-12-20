use std::path::Path;

/// Grava um arquivo com permissão 0600 (só o dono lê), de forma atômica.
pub fn write_private(path: &Path, contents: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    // Um nome por gravação: duas ao mesmo tempo no mesmo arquivo não podem dividir o temporário.
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let next = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = path.with_extension(format!("tmp-{}-{next}", std::process::id()));
    {
        use std::io::Write;
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut f = opts.open(&tmp)?;
        f.write_all(contents)?;
        f.sync_all()?;
    }
    std::fs::rename(&tmp, path)
}

pub fn short_hash(input: &str) -> String {
    let mut h = sha1_smol::Sha1::new();
    h.update(input.as_bytes());
    h.digest().to_string()[..12].to_string()
}

pub fn now_secs() -> i64 {
    chrono::Utc::now().timestamp()
}
