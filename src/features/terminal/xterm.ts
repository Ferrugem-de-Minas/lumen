import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { openUrl } from "@tauri-apps/plugin-opener";
import "@xterm/xterm/css/xterm.css";

export function b64ToBytes(b64: string) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** An xterm with the look of the app, already on the screen. */
export function createXterm(host: HTMLElement, fontSize: number, theme: string) {
  const term = new XTerm({
    fontFamily: "JetBrains Mono, SFMono-Regular, Menlo, Consolas, monospace",
    fontSize,
    cursorBlink: true,
    allowProposedApi: true,
    scrollback: 10000,
    theme: theme === "light"
      ? { background: "#fbfbfd", foreground: "#1f2430", cursor: "#4f5bd5", selectionBackground: "#c7cdf8" }
      : { background: "#0c0e13", foreground: "#d7dae3", cursor: "#8b9bff", selectionBackground: "#2c3352" },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon((_e, uri) => openUrl(uri)));
  term.open(host);
  requestAnimationFrame(() => fit.fit());
  return { term, fit };
}
