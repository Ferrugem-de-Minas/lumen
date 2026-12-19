import { invoke } from "@tauri-apps/api/core";

const report = (message: string) => invoke("frontend_log", { level: "error", message }).catch(() => {});
window.addEventListener("error", (e) => report(`${e.message} @ ${e.filename}:${e.lineno}`));
window.addEventListener("unhandledrejection", (e) => report(`promise: ${String((e.reason && (e.reason.message ?? JSON.stringify(e.reason))) ?? e.reason)}`));
invoke("frontend_log", { level: "info", message: "frontend iniciado" }).catch(() => {});

import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles.css";

// Bloqueia o menu de contexto nativo fora de campos de texto (parece app, não página web).
window.addEventListener("contextmenu", (e) => {
  const t = e.target as HTMLElement;
  if (!t.closest("input, textarea, .cm-editor, .xterm, pre, .logs-body")) e.preventDefault();
});

// Sem StrictMode: em dev ele monta os efeitos duas vezes, e um terminal de nó
// criaria dois pods privilegiados no cluster.
ReactDOM.createRoot(document.getElementById("root")!).render(<App />);
