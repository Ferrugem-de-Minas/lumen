// Evita a janela de console extra no Windows em release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `lumen mcp`: o servidor MCP do terminal, no lugar da janela.
    if std::env::args().nth(1).as_deref() == Some("mcp") {
        return lumen_lib::mcp::stdio();
    }
    lumen_lib::run()
}
