import { tr } from "../../lib/i18n";
import { useEffect, useRef, useState } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { openUrl } from "@tauri-apps/plugin-opener";
import "@xterm/xterm/css/xterm.css";
import { api, termChannel, termExitChannel } from "../../api";
import { errMessage } from "../../api/gateway";
import { useStore, type DockTab } from "../../state/store";

type TermTab = Extract<DockTab, { kind: "terminal" }>;

type Status = "opening" | "open" | "closed";

/** Terminais abertos, por id da aba: é por aqui que o MCP lê e digita. */
export const openTerminals = new Map<string, { term: XTerm; status: () => Status; write: (data: string) => Promise<void> }>();

function b64ToBytes(b64: string) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function TerminalView({ tab, visible }: { tab: TermTab; visible: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const fit = useRef<FitAddon | null>(null);
  const termId = useRef<string | null>(null);
  const [status, setStatusState] = useState<Status>("opening");
  const current = useRef<Status>("opening");
  const setStatus = (s: Status) => {
    current.current = s;
    setStatusState(s);
  };
  const fontSize = useStore((s) => s.settings?.terminalFontSize ?? 13);
  const theme = useStore((s) => s.settings?.theme ?? "dark");

  useEffect(() => {
    if (!host.current) return;
    const light = theme === "light";
    const term = new XTerm({
      fontFamily: "JetBrains Mono, SFMono-Regular, Menlo, Consolas, monospace",
      fontSize,
      cursorBlink: true,
      allowProposedApi: true,
      scrollback: 10000,
      theme: light
        ? { background: "#fbfbfd", foreground: "#1f2430", cursor: "#4f5bd5", selectionBackground: "#c7cdf8" }
        : { background: "#0c0e13", foreground: "#d7dae3", cursor: "#8b9bff", selectionBackground: "#2c3352" },
    });
    const f = new FitAddon();
    fit.current = f;
    term.loadAddon(f);
    term.loadAddon(new WebLinksAddon((_e, uri) => openUrl(uri)));
    term.open(host.current);
    requestAnimationFrame(() => f.fit());
    openTerminals.set(tab.id, {
      term,
      status: () => current.current,
      write: (data) => (termId.current ? api.termWrite(termId.current, data) : Promise.reject(new Error("the terminal is closed"))),
    });
    let offData: (() => void) | null = null;
    let offExit: (() => void) | null = null;
    let disposed = false;

    const opening =
      tab.mode === "pod"
        ? api.termPod(tab.ctx!, tab.target.namespace!, tab.target.pod!, tab.target.container)
        : tab.mode === "node"
          ? (term.writeln(`\x1b[2m${tr("Criando o pod de shell no nó… isso pode levar alguns segundos.", "Creating the node shell pod… this may take a few seconds.")}\x1b[0m`), api.termNode(tab.ctx!, tab.target.node!))
          : api.termLocal(tab.ctx, null);

    opening
      .then((id) => {
        if (disposed) return api.termClose(id);
        termId.current = id;
        setStatus("open");
        offData = termChannel.on(id, (m) => term.write(b64ToBytes(m.data)));
        offExit = termExitChannel.on(id, (m) => {
          setStatus("closed");
          term.writeln(tr(`\r\n\x1b[2m[sessão encerrada${m.message ? `: ${m.message}` : ""}]\x1b[0m`, `\r\n\x1b[2m[session ended${m.message ? `: ${m.message}` : ""}]\x1b[0m`));
        });
        api.termResize(id, term.cols, term.rows);
      })
      .catch((e) => {
        setStatus("closed");
        term.writeln(`\x1b[31m${errMessage(e)}\x1b[0m`);
      });

    const d1 = term.onData((data) => termId.current && api.termWrite(termId.current, data).catch(() => {}));
    const d2 = term.onResize(({ cols, rows }) => termId.current && api.termResize(termId.current, cols, rows));
    const ro = new ResizeObserver(() => {
      try {
        f.fit();
      } catch {
        /* host invisível */
      }
    });
    ro.observe(host.current);
    return () => {
      disposed = true;
      openTerminals.delete(tab.id);
      ro.disconnect();
      d1.dispose();
      d2.dispose();
      offData?.();
      offExit?.();
      if (termId.current) api.termClose(termId.current);
      term.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (visible) requestAnimationFrame(() => fit.current?.fit());
  }, [visible]);

  return (
    <div className="term-wrap">
      {status === "opening" && <div className="term-status">{tr("conectando…", "connecting…")}</div>}
      <div className="term-host" ref={host} />
    </div>
  );
}
