//! Arquivos de um container: o que se lista e como as cópias avançam.

use serde::{Deserialize, Serialize};

/// Uma pasta ou um arquivo dentro de um container.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileTarget {
    pub namespace: String,
    pub pod: String,
    pub container: String,
    /// Container temporário usado para chegar aos arquivos, quando `container` não tem shell.
    pub helper: Option<String>,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    /// dir | file | link | other
    pub kind: &'static str,
    pub size: u64,
    /// Segundos desde 1970.
    pub modified: i64,
    /// "rwxr-xr-x"
    pub mode: String,
    pub owner: String,
    pub link: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    /// O caminho de verdade, depois de seguir os links.
    pub path: String,
    pub entries: Vec<FileEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferMsg {
    pub id: String,
    pub bytes: u64,
    pub done: bool,
    pub error: Option<String>,
}

/// Lê a saída do script de listagem: a primeira linha é o caminho, `L` são links
/// (nome, tab, destino) e `S` são os itens (modo em hexa, tamanho, data, dono, nome).
pub fn parse_listing(out: &str) -> Listing {
    let mut lines = out.lines();
    let path = lines.next().unwrap_or("/").to_string();
    let mut links = std::collections::HashMap::new();
    let mut entries = vec![];
    for l in lines {
        if let Some((name, to)) = l.strip_prefix('L').and_then(|l| l.split_once('\t')) {
            links.insert(name.to_string(), to.to_string());
        } else if let Some(s) = l.strip_prefix('S') {
            let p: Vec<&str> = s.splitn(5, ' ').collect();
            let [mode, size, modified, owner, name] = p[..] else { continue };
            let Ok(mode) = u32::from_str_radix(mode, 16) else { continue };
            if name == "." || name == ".." {
                continue;
            }
            entries.push(FileEntry {
                name: name.into(),
                kind: match mode & 0o170000 {
                    0o040000 => "dir",
                    0o100000 => "file",
                    0o120000 => "link",
                    _ => "other",
                },
                size: size.parse().unwrap_or(0),
                modified: modified.parse().unwrap_or(0),
                mode: permissions(mode),
                owner: owner.into(),
                link: links.get(name).cloned(),
            });
        }
    }
    entries.sort_by(|a, b| (a.kind != "dir", a.name.to_lowercase()).cmp(&(b.kind != "dir", b.name.to_lowercase())));
    Listing { path, entries }
}

fn permissions(mode: u32) -> String {
    (0..9).rev().map(|bit| if mode & (1 << bit) != 0 { ['x', 'w', 'r'][bit as usize % 3] } else { '-' }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_listing() {
        let l = parse_listing("/etc\nLrun\t/run\nS41ed 4096 1700000000 root:root ssl\nS81a4 12 1700000001 app:app a b.txt\nSa1ff 4 1700000002 root:root run\nS41ed 0 0 root:root ..\n");
        assert_eq!(l.path, "/etc");
        assert_eq!(l.entries.iter().map(|e| (e.name.as_str(), e.kind)).collect::<Vec<_>>(), [("ssl", "dir"), ("a b.txt", "file"), ("run", "link")]);
        assert_eq!((l.entries[1].mode.as_str(), l.entries[1].size), ("rw-r--r--", 12));
        assert_eq!(l.entries[2].link.as_deref(), Some("/run"));
    }
}
