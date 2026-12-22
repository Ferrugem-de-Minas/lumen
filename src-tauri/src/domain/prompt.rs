//! Perguntas de um programa de login (senha, código de MFA, chave do servidor) feitas durante a conexão.

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PromptKind {
    /// O plugin de credenciais do kubeconfig.
    Login,
    /// O ssh até o bastion.
    Ssh,
}

/// Abre ou fecha a janela com a pergunta. O texto vai pelos eventos de terminal, com o mesmo id.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptMsg {
    pub id: String,
    pub context: String,
    pub kind: PromptKind,
    pub title: String,
    pub open: bool,
}

/// Até onde um programa pode incomodar a pessoa.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Asking {
    /// O programa não pergunta nada; o que ele escrever é só mensagem.
    Never,
    /// Ninguém pediu esta conexão agora: se ele perguntar, desiste.
    GiveUp,
    /// A pessoa está esperando: mostra a pergunta.
    Show,
}
