//! Arquivos de um container, por comandos comuns do shell dele. Imagens sem shell
//! (distroless) passam por um container temporário, que os enxerga em /proc/1/root.

use crate::domain::files::{parse_listing, FileTarget, Listing};
use crate::domain::{AppError, AppResult};
use k8s_openapi::api::core::v1::Pod;
use kube::api::{Api, AttachParams, AttachedProcess, Patch, PatchParams};
use kube::runtime::wait::await_condition;
use kube::Client;
use serde_json::json;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio_util::io::SyncIoBridge;

const HELPER_ROOT: &str = "/proc/1/root";
const HELPER_PREFIX: &str = "lumen-files-";
/// O container temporário para sozinho depois disso.
const HELPER_SECONDS: u32 = 4 * 3600;

/// Segue os links um a um, sempre a partir de `$1`: visto do container temporário, um link
/// para /run apontaria para o /run dele. No fim, `$D` é o caminho de verdade.
const RESOLVE: &str = r#"R=$1; rest=$2; cur=; n=0
while [ -n "$rest" ]; do
  part=${rest%%/*}
  case $rest in */*) rest=${rest#*/};; *) rest=;; esac
  case $part in ''|.) continue;; ..) cur=${cur%/*}; continue;; esac
  if [ -L "$R$cur/$part" ]; then
    n=$((n+1)); [ $n -gt 40 ] && { echo 'too many links' >&2; exit 1; }
    link=$(readlink "$R$cur/$part") || exit 1
    case $link in /*) cur=;; esac
    rest=$link${rest:+/$rest}
  else
    cur=$cur/$part
  fi
done
D=$R${cur:-/}
[ -e "$D" ] || { echo LUMEN_MISSING >&2; exit 1; }
"#;

const LIST: &str = r#"[ -d "$D" ] || { echo LUMEN_NOT_DIR >&2; exit 1; }
command -v stat >/dev/null || { echo LUMEN_NO_TOOLS >&2; exit 1; }
cd "$D" || exit 1
printf '%s\n' "${cur:-/}"
for f in .* *; do [ -L "$f" ] && printf 'L%s\t%s\n' "$f" "$(readlink "$f")"; done
stat -c 'S%f %s %Y %U:%G %n' -- .* * 2>/dev/null
exit 0
"#;

const NEED_TAR: &str = "command -v tar >/dev/null || { echo LUMEN_NO_TOOLS >&2; exit 1; }\n";

fn api(client: Client, t: &FileTarget) -> Api<Pod> {
    Api::namespaced(client, &t.namespace)
}

fn command(t: &FileTarget, script: &str, extra: &[&str]) -> Vec<String> {
    let root = if t.helper.is_some() { HELPER_ROOT } else { "" };
    let mut c = vec!["sh".into(), "-c".into(), format!("{RESOLVE}{script}"), "lumen".into(), root.into(), t.path.clone()];
    c.extend(extra.iter().map(|s| s.to_string()));
    c
}

async fn exec(client: Client, t: &FileTarget, command: Vec<String>, stdin: bool) -> AppResult<AttachedProcess> {
    let params = AttachParams { container: Some(t.helper.clone().unwrap_or_else(|| t.container.clone())), stdin, stdout: true, stderr: true, tty: false, ..Default::default() };
    api(client, t).exec(&t.pod, command, &params).await.map_err(|e| explain(&AppError::from(e).to_string()))
}

/// Dá um código ao que a interface sabe resolver e um texto claro ao resto.
fn explain(message: &str) -> AppError {
    let m = message.trim();
    if m.contains("LUMEN_NOT_DIR") {
        AppError::new("not_dir", crate::i18n::tr("Não é uma pasta", "Not a folder"))
    } else if m.contains("LUMEN_MISSING") {
        AppError::new("not_found", crate::i18n::tr("Esse caminho não existe no container, ou você não tem permissão para vê-lo", "This path doesn't exist in the container, or you can't see it"))
    } else if m.contains("LUMEN_NO_TOOLS") || ["executable file not found", "no such file or directory: unknown", "stat sh", "stat /bin/sh"].iter().any(|p| m.contains(p)) {
        AppError::new("no_shell", crate::i18n::tr("Este container não tem as ferramentas (sh, stat, tar) para mostrar os arquivos", "This container doesn't have the tools (sh, stat, tar) to show its files"))
    } else {
        AppError::msg(m)
    }
}

/// Lê o stderr em paralelo e, no fim, diz se o comando deu certo.
struct Ending {
    stderr: tokio::task::JoinHandle<String>,
    status: std::pin::Pin<Box<dyn std::future::Future<Output = Option<k8s_openapi::apimachinery::pkg::apis::meta::v1::Status>> + Send>>,
}

impl Ending {
    fn of(p: &mut AttachedProcess) -> Self {
        let mut stderr = p.stderr();
        let status = p.take_status();
        Self {
            stderr: tokio::spawn(async move {
                let mut text = Vec::new();
                if let Some(e) = stderr.as_mut() {
                    let _ = e.take(16 * 1024).read_to_end(&mut text).await;
                }
                String::from_utf8_lossy(&text).trim().to_string()
            }),
            status: Box::pin(async move {
                match status {
                    Some(s) => s.await,
                    None => None,
                }
            }),
        }
    }

    async fn check(self) -> AppResult<()> {
        let status = self.status.await;
        let stderr = self.stderr.await.unwrap_or_default();
        match status {
            Some(s) if s.status.as_deref() == Some("Success") => Ok(()),
            Some(s) => Err(explain(&if stderr.is_empty() { s.message.unwrap_or_default() } else { stderr })),
            // Sem o status não dá para saber se a cópia chegou inteira.
            None => Err(explain(if stderr.is_empty() { crate::i18n::tr("a conexão caiu no meio", "the connection dropped midway") } else { &stderr })),
        }
    }
}

pub async fn list(client: Client, t: &FileTarget) -> AppResult<Listing> {
    let mut p = exec(client, t, command(t, LIST, &[]), false).await?;
    let ending = Ending::of(&mut p);
    let mut out = Vec::new();
    if let Some(mut stdout) = p.stdout() {
        stdout.read_to_end(&mut out).await?;
    }
    ending.check().await?;
    Ok(parse_listing(&String::from_utf8_lossy(&out)))
}

/// Conta o que passa por um leitor ou escritor.
struct Counted<T> {
    inner: T,
    bytes: Arc<AtomicU64>,
}

impl<R: Read> Read for Counted<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.bytes.fetch_add(n as u64, Ordering::Relaxed);
        Ok(n)
    }
}

impl<W: Write> Write for Counted<W> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let n = self.inner.write(buf)?;
        self.bytes.fetch_add(n as u64, Ordering::Relaxed);
        Ok(n)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}

/// Espera uma cópia feita em outra thread, avisando quanto já passou.
async fn watch_copy<T>(task: tokio::task::JoinHandle<T>, bytes: &AtomicU64, progress: &(dyn Fn(u64) + Send + Sync)) -> AppResult<T> {
    tokio::pin!(task);
    loop {
        tokio::select! {
            r = &mut task => {
                progress(bytes.load(Ordering::Relaxed));
                return r.map_err(|e| AppError::msg(e.to_string()));
            }
            _ = tokio::time::sleep(Duration::from_millis(200)) => progress(bytes.load(Ordering::Relaxed)),
        }
    }
}

/// O que ainda não chegou inteiro fica com outro nome, e some se a cópia falhar ou for cancelada.
struct Partial(PathBuf);

impl Partial {
    fn of(local: &Path) -> Self {
        let name = local.file_name().and_then(|n| n.to_str()).unwrap_or("download");
        Self(local.with_file_name(format!(".{name}.{}.part", &uuid::Uuid::new_v4().to_string()[..8])))
    }
}

impl Drop for Partial {
    fn drop(&mut self) {
        let _ = if self.0.is_dir() { std::fs::remove_dir_all(&self.0) } else { std::fs::remove_file(&self.0) };
    }
}

pub async fn download(client: Client, t: &FileTarget, local: &Path, dir: bool, progress: &(dyn Fn(u64) + Send + Sync)) -> AppResult<u64> {
    if dir && local.exists() {
        return Err(AppError::msg(crate::trf!("Já existe {}", "{} already exists", local.display())));
    }
    let script = if dir {
        format!("[ -d \"$D\" ] || {{ echo LUMEN_NOT_DIR >&2; exit 1; }}\n{NEED_TAR}cd \"$D\" && tar cf - .")
    } else {
        "cat \"$D\"".to_string()
    };
    let mut p = exec(client, t, command(t, &script, &[]), false).await?;
    let ending = Ending::of(&mut p);
    let stdout = p.stdout().ok_or_else(|| AppError::msg(crate::i18n::tr("sem stdout", "no stdout")))?;
    let partial = Partial::of(local);
    let total = if dir {
        let bytes = Arc::new(AtomicU64::new(0));
        let reader = Counted { inner: SyncIoBridge::new(stdout), bytes: bytes.clone() };
        let to = partial.0.clone();
        watch_copy(tokio::task::spawn_blocking(move || unpack(reader, &to)), &bytes, progress).await??;
        bytes.load(Ordering::Relaxed)
    } else {
        copy_to_file(stdout, &partial.0, progress).await?
    };
    ending.check().await?;
    std::fs::rename(&partial.0, local)?;
    Ok(total)
}

async fn copy_to_file(mut from: impl AsyncRead + Unpin, to: &Path, progress: &(dyn Fn(u64) + Send + Sync)) -> AppResult<u64> {
    let mut f = tokio::fs::File::create(to).await?;
    let mut buf = vec![0u8; 64 * 1024];
    let mut total = 0;
    loop {
        let n = from.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        f.write_all(&buf[..n]).await?;
        total += n as u64;
        progress(total);
    }
    f.sync_all().await?;
    Ok(total)
}

/// Abre o tar em `to`. O container pode ser hostil: nada é gravado fora de `to`, e
/// dispositivos ficam de fora.
fn unpack(reader: impl Read, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    let mut archive = tar::Archive::new(reader);
    archive.set_preserve_permissions(false);
    archive.set_overwrite(true);
    for entry in archive.entries()? {
        let mut entry = entry?;
        let kind = entry.header().entry_type();
        if kind.is_file() || kind.is_dir() || kind.is_symlink() || kind.is_hard_link() {
            // `unpack_in` recusa ".." e caminhos que passem por links para fora.
            entry.unpack_in(to)?;
        }
    }
    // Lê o resto, para o tar do outro lado não terminar com erro.
    std::io::copy(&mut archive.into_inner(), &mut std::io::sink())?;
    Ok(())
}

fn pack<W: Write>(to: W, name: &str, from: &Path) -> std::io::Result<W> {
    let mut b = tar::Builder::new(to);
    b.follow_symlinks(false);
    b.append_dir_all(name, from)?;
    let mut w = b.into_inner()?;
    w.flush()?;
    Ok(w)
}

pub async fn upload(client: Client, t: &FileTarget, local: &Path, progress: &(dyn Fn(u64) + Send + Sync)) -> AppResult<u64> {
    let meta = std::fs::metadata(local).map_err(|e| AppError::msg(format!("{}: {e}", local.display())))?;
    let name = match local.components().next_back() {
        Some(Component::Normal(n)) => n.to_string_lossy().to_string(),
        _ => return Err(AppError::msg(crate::trf!("caminho inválido: {}", "invalid path: {}", local.display()))),
    };
    let size = if meta.is_dir() {
        // Mede o tar antes de mandar: o outro lado precisa saber onde ele termina.
        let (from, name) = (local.to_path_buf(), name.clone());
        let bytes = Arc::new(AtomicU64::new(0));
        let sink = Counted { inner: std::io::sink(), bytes: bytes.clone() };
        tokio::task::spawn_blocking(move || pack(sink, &name, &from)).await.map_err(|e| AppError::msg(e.to_string()))??;
        bytes.load(Ordering::Relaxed)
    } else {
        meta.len()
    };
    let into = "[ -d \"$D\" ] || { echo LUMEN_NOT_DIR >&2; exit 1; }\ncd \"$D\" || exit 1\n";
    // `head -c` termina sozinho: em clusters antigos não dá para avisar o fim do stdin.
    let script = if meta.is_dir() {
        format!("{into}{NEED_TAR}head -c \"$4\" | tar xf -")
    } else {
        format!("{into}[ -d \"./$3\" ] && {{ echo \"$3: is a directory\" >&2; exit 1; }}\nhead -c \"$4\" > \"./$3\" && [ \"$(wc -c < \"./$3\")\" -eq \"$4\" ] || {{ echo 'incomplete copy' >&2; exit 1; }}")
    };
    let mut p = exec(client, t, command(t, &script, &[&name, &size.to_string()]), true).await?;
    let ending = Ending::of(&mut p);
    let mut stdin = p.stdin().ok_or_else(|| AppError::msg(crate::i18n::tr("sem stdin", "no stdin")))?;
    let bytes = Arc::new(AtomicU64::new(0));
    let copy = async {
        if meta.is_dir() {
            let writer = Counted { inner: SyncIoBridge::new(stdin), bytes: bytes.clone() };
            let (from, name) = (local.to_path_buf(), name.clone());
            // `stdin` volta junto: solto antes do fim, ele fecharia a conexão.
            let task = tokio::task::spawn_blocking(move || pack(writer, &name, &from));
            let _stdin = watch_copy(task, &bytes, progress).await??;
            if bytes.load(Ordering::Relaxed) != size {
                return Err(AppError::msg(crate::i18n::tr("a pasta mudou durante a cópia", "the folder changed during the copy")));
            }
        } else {
            let mut f = tokio::fs::File::open(local).await?.take(meta.len());
            let mut buf = vec![0u8; 32 * 1024];
            let mut total = 0;
            loop {
                let n = f.read(&mut buf).await?;
                if n == 0 {
                    break;
                }
                stdin.write_all(&buf[..n]).await?;
                total += n as u64;
                bytes.store(total, Ordering::Relaxed);
                progress(total);
            }
            stdin.flush().await?;
        }
        Ok::<_, AppError>(())
    };
    // Se o comando falhar logo (sem permissão, disco cheio), o motivo dele vale mais que o do envio.
    let check = ending.check();
    tokio::pin!(check);
    tokio::select! {
        done = &mut check => done?,
        sent = copy => match sent {
            Ok(()) => check.await?,
            Err(e) => return Err(tokio::time::timeout(Duration::from_secs(5), check).await.ok().and_then(|r| r.err()).unwrap_or(e)),
        },
    }
    Ok(bytes.load(Ordering::Relaxed))
}

pub async fn add_helper(client: Client, t: &FileTarget, image: &str) -> AppResult<String> {
    let pods = api(client, t);
    let pod = pods.get(&t.pod).await?;
    let spec = pod.spec.clone().unwrap_or_default();
    if let Some(name) = running_helper(&pod, &t.container) {
        return Ok(name);
    }
    if spec.share_process_namespace == Some(true) {
        return Err(AppError::msg(crate::i18n::tr("Este pod divide os processos entre os containers (shareProcessNamespace), então não dá para chegar aos arquivos por um container temporário", "This pod shares processes between containers (shareProcessNamespace), so a temporary container can't reach the files")));
    }
    let own = spec.containers.iter().find(|c| c.name == t.container).and_then(|c| c.security_context.clone()).unwrap_or_default();
    let shared = spec.security_context.clone().unwrap_or_default();
    let user = own.run_as_user.or(shared.run_as_user);
    // Só alcança os arquivos quem tem o mesmo usuário do container, ou root com SYS_PTRACE.
    let security = match user {
        Some(uid) if uid != 0 => json!({
            "runAsUser": uid, "runAsGroup": own.run_as_group.or(shared.run_as_group), "runAsNonRoot": true,
            "allowPrivilegeEscalation": false, "capabilities": {"drop": ["ALL"]}, "seccompProfile": {"type": "RuntimeDefault"}
        }),
        _ => json!({ "runAsUser": 0, "runAsNonRoot": false, "capabilities": {"add": ["SYS_PTRACE"]} }),
    };
    let name = format!("{HELPER_PREFIX}{}", &uuid::Uuid::new_v4().to_string()[..5]);
    let patch = json!({ "spec": { "ephemeralContainers": [{
        "name": name, "image": image, "targetContainerName": t.container,
        "command": ["sleep", HELPER_SECONDS.to_string()], "securityContext": security
    }]}});
    pods.patch_ephemeral_containers(&t.pod, &PatchParams::default(), &Patch::Strategic(patch)).await?;
    let ready = await_condition(pods.clone(), &t.pod, |p: Option<&Pod>| p.is_none_or(|p| helper_state(p, &name).is_some()));
    if tokio::time::timeout(Duration::from_secs(120), ready).await.is_err() {
        return Err(AppError::msg(crate::trf!("O container temporário não começou em 2 minutos. O cluster consegue baixar a imagem {image}?", "The temporary container didn't start within 2 minutes. Can the cluster pull the image {image}?")));
    }
    match helper_state(&pods.get(&t.pod).await?, &name) {
        Some(Ok(())) => Ok(name),
        Some(Err(why)) => Err(AppError::msg(why)),
        None => Err(AppError::msg(crate::i18n::tr("O pod foi recriado no meio", "The pod was recreated midway"))),
    }
}

/// `Ok` se está rodando, `Err` com o motivo se não vai rodar, `None` se ainda está começando.
fn helper_state(p: &Pod, name: &str) -> Option<Result<(), String>> {
    let st = p.status.as_ref()?.ephemeral_container_statuses.iter().flatten().find(|c| c.name == name)?.state.as_ref()?;
    if st.running.is_some() {
        return Some(Ok(()));
    }
    let text = |r: &Option<String>, m: &Option<String>| format!("{}: {}", r.clone().unwrap_or_default(), m.clone().unwrap_or_default());
    if let Some(t) = &st.terminated {
        return Some(Err(text(&t.reason, &t.message)));
    }
    let w = st.waiting.as_ref()?;
    let hopeless = ["ErrImagePull", "ImagePullBackOff", "InvalidImageName", "CreateContainerConfigError", "CreateContainerError", "RunContainerError"];
    w.reason.as_deref().filter(|r| hopeless.contains(r)).map(|_| Err(text(&w.reason, &w.message)))
}

fn running_helper(p: &Pod, target: &str) -> Option<String> {
    p.spec
        .as_ref()?
        .ephemeral_containers
        .iter()
        .flatten()
        .filter(|c| c.name.starts_with(HELPER_PREFIX) && c.target_container_name.as_deref() == Some(target))
        .find(|c| matches!(helper_state(p, &c.name), Some(Ok(()))))
        .map(|c| c.name.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_from_a_container_is_written_outside_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        let mut b = tar::Builder::new(Vec::new());
        let mut add = |path: &str, link: Option<&str>| {
            let mut h = tar::Header::new_gnu();
            h.as_gnu_mut().unwrap().name[..path.len()].copy_from_slice(path.as_bytes());
            h.set_mode(0o644);
            if let Some(l) = link {
                h.set_entry_type(tar::EntryType::Symlink);
                h.set_link_name(l).unwrap();
                h.set_size(0);
                h.set_cksum();
                b.append(&h, &b""[..]).unwrap();
            } else {
                h.set_size(2);
                h.set_cksum();
                b.append(&h, &b"hi"[..]).unwrap();
            }
        };
        add("ok.txt", None);
        add("../evil.txt", None);
        add("out", Some(".."));
        add("out/evil2.txt", None);
        let bytes = b.into_inner().unwrap();
        let to = dir.path().join("in");
        let _ = unpack(&bytes[..], &to);
        assert_eq!(std::fs::read_to_string(to.join("ok.txt")).unwrap(), "hi");
        assert!(!dir.path().join("evil.txt").exists() && !dir.path().join("evil2.txt").exists());
    }

    #[test]
    fn a_missing_shell_can_be_worked_around() {
        assert_eq!(explain("OCI runtime exec failed: exec: \"sh\": executable file not found in $PATH").code(), "no_shell");
        assert_eq!(explain("LUMEN_NOT_DIR").code(), "not_dir");
        assert_eq!(explain("cat: /x: Permission denied").code(), "error");
    }
}
