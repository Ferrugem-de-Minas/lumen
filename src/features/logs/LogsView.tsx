import { locale, tr } from "../../lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { Download, Pause, Play, Search, Trash2, WrapText } from "lucide-react";
import { api, logsChannel } from "../../api";
import { errMessage } from "../../api/gateway";
import { getState, toast, type DockTab } from "../../state/store";
import { IconButton } from "../../components/ui";

type LogsTab = Extract<DockTab, { kind: "logs" }>;
const MAX_LINES = 50_000;
const LINE_H = 18;

// Cores ANSI básicas: remove os códigos e marca níveis de log comuns.
const ANSI = /\x1b\[[0-9;]*m/g;
function level(line: string): string {
  if (/\b(ERROR|ERR|FATAL|PANIC|error|fatal)\b/.test(line)) return "lv-err";
  if (/\b(WARN|WARNING|warn)\b/.test(line)) return "lv-warn";
  if (/\b(DEBUG|TRACE|debug)\b/.test(line)) return "lv-dbg";
  return "";
}

export function LogsView({ tab, visible }: { tab: LogsTab; visible: boolean }) {
  const [container, setContainer] = useState(tab.container);
  const [follow, setFollow] = useState(true);
  const [timestamps, setTimestamps] = useState(false);
  const [previous, setPrevious] = useState(false);
  const [wrap, setWrap] = useState(false);
  const [query, setQuery] = useState("");
  const [lines, setLines] = useState<string[]>([]);
  const [state, setState] = useState<"loading" | "streaming" | "done" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const buf = useRef<string[]>([]);
  const scroller = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(300);
  const stick = useRef(true);
  const tail = getState().settings?.logTailLines ?? 500;

  useEffect(() => {
    let id: string | null = null;
    let off: (() => void) | null = null;
    let cancelled = false;
    buf.current = [];
    setLines([]);
    setState("loading");
    setError(null);
    let raf = 0;
    const push = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (buf.current.length > MAX_LINES) buf.current = buf.current.slice(-MAX_LINES);
        setLines([...buf.current]);
      });
    };
    api
      .logsStart(tab.ctx, tab.namespace, tab.pod, { container, tailLines: tail, previous, timestamps, follow: true })
      .then((lid) => {
        if (cancelled) return api.logsStop(lid);
        id = lid;
        setState("streaming");
        off = logsChannel.on(lid, (m) => {
          if (m.lines.length) {
            buf.current.push(...m.lines.map((l) => l.replace(ANSI, "")));
            push();
          }
          if (m.done) {
            setState(m.error ? "error" : "done");
            if (m.error) setError(m.error);
          }
        });
      })
      .catch((e) => {
        setState("error");
        setError(errMessage(e));
      });
    return () => {
      cancelled = true;
      off?.();
      if (id) api.logsStop(id);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [tab.ctx, tab.namespace, tab.pod, container, previous, timestamps, tail]);

  const shown = useMemo(() => {
    if (!query) return lines;
    const q = query.toLowerCase();
    return lines.filter((l) => l.toLowerCase().includes(q));
  }, [lines, query]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = scroller.current;
    if (el && follow && stick.current && visible) el.scrollTop = el.scrollHeight;
  }, [shown, follow, visible]);

  const onScroll = () => {
    const el = scroller.current!;
    setScrollTop(el.scrollTop);
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < LINE_H * 2;
  };

  // Janela visível (sem quebra de linha dá para virtualizar com altura fixa).
  const start = wrap ? 0 : Math.max(0, Math.floor(scrollTop / LINE_H) - 20);
  const end = wrap ? shown.length : Math.min(shown.length, start + Math.ceil(height / LINE_H) + 40);
  const slice = wrap ? shown.slice(-5000) : shown.slice(start, end);

  const download = async () => {
    const path = await save({ defaultPath: `${tab.pod}-${container}.log` });
    if (!path) return;
    try {
      await api.logsSave(tab.ctx, tab.namespace, tab.pod, { container, previous, timestamps, follow: false }, path);
      toast("ok", tr("Log salvo", "Log saved"), path);
    } catch (e) {
      toast("bad", tr("Não consegui salvar o log", "Couldn't save the log"), errMessage(e));
    }
  };

  const hl = (l: string) => {
    if (!query) return l;
    const i = l.toLowerCase().indexOf(query.toLowerCase());
    if (i < 0) return l;
    return (
      <>
        {l.slice(0, i)}
        <mark>{l.slice(i, i + query.length)}</mark>
        {l.slice(i + query.length)}
      </>
    );
  };

  return (
    <div className="logs">
      <div className="logs-bar">
        {tab.containers.length > 1 && (
          <select value={container} onChange={(e) => setContainer(e.target.value)} className="select sm">
            {tab.containers.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        )}
        <div className="search sm">
          <Search size={13} />
          <input placeholder={tr("Filtrar linhas", "Filter lines")} value={query} onChange={(e) => setQuery(e.target.value)} />
          {query && <span className="dim small">{shown.length}</span>}
        </div>
        <label className="check"><input type="checkbox" checked={timestamps} onChange={(e) => setTimestamps(e.target.checked)} />{tr(" horário", " time")}</label>
        <label className="check"><input type="checkbox" checked={previous} onChange={(e) => setPrevious(e.target.checked)} />{tr(" execução anterior", " previous run")}</label>
        <div className="spacer" />
        <span className={`stream-dot ${state}`} title={state} />
        <span className="dim small">{lines.length.toLocaleString(locale)}{tr(" linhas", " lines")}</span>
        <IconButton title={follow ? tr("Pausar rolagem", "Pause scrolling") : tr("Seguir o fim", "Follow the end")} onClick={() => { setFollow(!follow); stick.current = true; }} active={follow}>
          {follow ? <Pause size={14} /> : <Play size={14} />}
        </IconButton>
        <IconButton title={tr("Quebrar linhas", "Wrap lines")} onClick={() => setWrap(!wrap)} active={wrap}><WrapText size={14} /></IconButton>
        <IconButton title={tr("Limpar", "Clear")} onClick={() => { buf.current = []; setLines([]); }}><Trash2 size={14} /></IconButton>
        <IconButton title={tr("Baixar log completo", "Download full log")} onClick={download}><Download size={14} /></IconButton>
      </div>
      <div className={`logs-body ${wrap ? "wrap" : ""}`} ref={scroller} onScroll={onScroll}>
        {error && <div className="logs-error">{error}</div>}
        {state === "loading" && <div className="dim pad">{tr("carregando logs…", "loading logs…")}</div>}
        {wrap ? (
          slice.map((l, i) => <div key={i} className={`ll ${level(l)}`}>{hl(l)}</div>)
        ) : (
          <div style={{ height: shown.length * LINE_H, position: "relative" }}>
            <div style={{ position: "absolute", top: start * LINE_H, left: 0, right: 0 }}>
              {slice.map((l, i) => (
                <div key={start + i} className={`ll ${level(l)}`} style={{ height: LINE_H }}>{hl(l)}</div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
