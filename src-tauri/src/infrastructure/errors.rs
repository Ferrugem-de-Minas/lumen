//! Converte os erros das bibliotecas no erro do app.

use crate::domain::AppError;

impl From<kube::Error> for AppError {
    fn from(e: kube::Error) -> Self {
        match &e {
            kube::Error::Api(s) => {
                let code = match s.code {
                    401 => "unauthorized",
                    403 => "forbidden",
                    404 => "not_found",
                    _ => "kube",
                };
                AppError::new(code, s.message.clone())
            }
            kube::Error::Auth(_) => AppError::with_causes("auth", &e),
            _ => AppError::with_causes("kube", &e),
        }
    }
}

impl From<reqwest::Error> for AppError {
    fn from(e: reqwest::Error) -> Self {
        AppError::with_causes("error", &e)
    }
}
