//! Camada de comandos Tauri: adaptadores finos entre a interface e os serviços.
//! Aqui não há regra de negócio, só conversão de tipos.

pub mod app;
pub mod clusters;
pub mod events;
pub mod files;
pub mod forwards;
pub mod helm;
pub mod resources;
pub mod settings;
pub mod sso;
pub mod streams;
pub mod terminals;

type S<'a> = tauri::State<'a, crate::state::AppState>;
type Win = tauri::WebviewWindow;
