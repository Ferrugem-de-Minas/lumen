//! Erro serializável devolvido aos comandos Tauri.

use serde::Serialize;

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("{0}")]
    Msg(String),
    #[error(transparent)]
    Kube(#[from] kube::Error),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error(transparent)]
    Yaml(#[from] serde_yaml::Error),
    #[error(transparent)]
    Http(#[from] reqwest::Error),
    #[error(transparent)]
    Other(#[from] anyhow::Error),
}

impl AppError {
    pub fn msg(m: impl Into<String>) -> Self {
        AppError::Msg(m.into())
    }

    /// Código curto que a interface usa para decidir o que mostrar
    /// (por exemplo, oferecer o login SSO quando a sessão expirou).
    pub fn code(&self) -> &'static str {
        match self {
            AppError::Kube(kube::Error::Api(s)) if s.code == 401 => "unauthorized",
            AppError::Kube(kube::Error::Api(s)) if s.code == 403 => "forbidden",
            AppError::Kube(kube::Error::Api(s)) if s.code == 404 => "not_found",
            AppError::Kube(kube::Error::Auth(_)) => "auth",
            AppError::Kube(_) => "kube",
            AppError::Msg(m) if m.starts_with("sso:login_required") || m.starts_with("sso:invalid_grant") => {
                "sso_login_required"
            }
            AppError::Msg(m) if m.starts_with("sso:") => "sso",
            _ => "error",
        }
    }
}

impl Serialize for AppError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut st = s.serialize_struct("AppError", 2)?;
        st.serialize_field("code", self.code())?;
        st.serialize_field("message", &human_message(self))?;
        st.end()
    }
}

fn human_message(e: &AppError) -> String {
    match e {
        AppError::Kube(kube::Error::Api(s)) => s.message.clone(),
        other => {
            // Junta a cadeia de causas, como o client-go faz, para que erros de
            // plugin exec ("getting credentials: exec: ...") cheguem inteiros.
            let mut msg = other.to_string();
            let mut src = std::error::Error::source(other);
            while let Some(s) = src {
                let t = s.to_string();
                if !msg.contains(&t) {
                    msg.push_str(": ");
                    msg.push_str(&t);
                }
                src = s.source();
            }
            msg
        }
    }
}

pub type AppResult<T> = Result<T, AppError>;

pub fn message_of(e: &AppError) -> String {
    human_message(e)
}
