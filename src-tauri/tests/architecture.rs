//! As dependências apontam para dentro: o domínio e a aplicação não conhecem o Tauri,
//! o Kubernetes, a rede, o disco nem as camadas de fora.

use std::path::Path;

fn check(dir: &Path, forbidden: &[&str], problems: &mut Vec<String>) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            check(&path, forbidden, problems);
            continue;
        }
        for (i, line) in std::fs::read_to_string(&path).unwrap().lines().enumerate() {
            let code = line.split("//").next().unwrap();
            for f in forbidden.iter().filter(|f| code.contains(**f)) {
                problems.push(format!("{}:{}: {f}", path.display(), i + 1));
            }
        }
    }
}

#[test]
fn dependencies_point_inward() {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let outside = ["tauri::", "kube::", "k8s_openapi::", "reqwest::", "std::fs", "tokio::fs", "tokio::net", "crate::infrastructure", "crate::commands", "crate::state"];
    let mut problems = vec![];
    check(&src.join("application"), &outside, &mut problems);
    check(&src.join("domain"), &outside, &mut problems);
    check(&src.join("domain"), &["crate::application", "tokio::"], &mut problems);
    assert!(problems.is_empty(), "{}", problems.join("\n"));
}
