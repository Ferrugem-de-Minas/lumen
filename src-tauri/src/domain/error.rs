//! Erro do app, com o código curto que a interface usa para decidir o que mostrar
//! (por exemplo, oferecer o login SSO quando a sessão expirou).
//! Quem converte erros do Kubernetes e da rede é a `infrastructure`.

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct AppError {
    code: &'static str,
    message: String,
}

pub type AppResult<T> = Result<T, AppError>;

impl AppError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }

    /// Mensagem pronta. O prefixo "sso:" escolhe o código.
    pub fn msg(message: impl Into<String>) -> Self {
        let message = message.into();
        let code = if message.starts_with("sso:login_required") || message.starts_with("sso:invalid_grant") {
            "sso_login_required"
        } else if message.starts_with("sso:") {
            "sso"
        } else {
            "error"
        };
        Self { code, message }
    }

    /// Junta a cadeia de causas, como o client-go faz, para que erros de
    /// plugin exec ("getting credentials: exec: ...") cheguem inteiros.
    pub fn with_causes(code: &'static str, error: &dyn std::error::Error) -> Self {
        let mut message = error.to_string();
        let mut source = error.source();
        while let Some(s) = source {
            let text = s.to_string();
            if !message.contains(&text) {
                message.push_str(": ");
                message.push_str(&text);
            }
            source = s.source();
        }
        Self { code, message }
    }

    pub fn code(&self) -> &'static str {
        self.code
    }

    pub fn message(&self) -> &str {
        &self.message
    }
}

impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for AppError {}

impl From<std::io::Error> for AppError {
    fn from(e: std::io::Error) -> Self {
        Self::with_causes("error", &e)
    }
}

impl From<serde_json::Error> for AppError {
    fn from(e: serde_json::Error) -> Self {
        Self::with_causes("error", &e)
    }
}

impl From<serde_yaml::Error> for AppError {
    fn from(e: serde_yaml::Error) -> Self {
        Self::with_causes("error", &e)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_prefix_chooses_the_code() {
        assert_eq!(AppError::msg("sso:login_required x").code(), "sso_login_required");
        assert_eq!(AppError::msg("sso:invalid_grant x").code(), "sso_login_required");
        assert_eq!(AppError::msg("sso: x").code(), "sso");
        assert_eq!(AppError::msg("x").code(), "error");
    }
}
