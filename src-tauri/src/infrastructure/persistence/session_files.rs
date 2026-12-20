use std::path::PathBuf;

use super::write_private;
use crate::application::ports::SessionStore;
use crate::domain::sso::Session;
use crate::domain::AppResult;

/// Por perfil, `<id>.json` com a sessão e `<id>.token` só com o token vigente.
pub struct SessionFiles {
    dir: PathBuf,
}

impl SessionFiles {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    fn session_path(&self, profile_id: &str) -> PathBuf {
        self.dir.join(format!("{profile_id}.json"))
    }
}

impl SessionStore for SessionFiles {
    fn load_all(&self) -> Vec<Session> {
        let Ok(files) = std::fs::read_dir(&self.dir) else { return vec![] };
        files
            .flatten()
            .map(|f| f.path())
            .filter(|p| p.extension().and_then(|x| x.to_str()) == Some("json"))
            .filter_map(|p| serde_json::from_str(&std::fs::read_to_string(p).ok()?).ok())
            .collect()
    }

    fn save(&self, session: &Session, bearer: &str) -> AppResult<()> {
        write_private(&self.token_path(&session.profile_id), bearer.as_bytes())?;
        Ok(write_private(&self.session_path(&session.profile_id), serde_json::to_string(session)?.as_bytes())?)
    }

    fn remove(&self, profile_id: &str) {
        let _ = std::fs::remove_file(self.session_path(profile_id));
        let _ = std::fs::remove_file(self.token_path(profile_id));
    }

    fn token_path(&self, profile_id: &str) -> PathBuf {
        self.dir.join(format!("{profile_id}.token"))
    }

    fn has_token(&self, profile_id: &str) -> bool {
        self.token_path(profile_id).exists()
    }
}
