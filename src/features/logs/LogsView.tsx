import { locale, tr } from "../../lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { Download, Pause, Play, Search, Trash2, WrapText } from "lucide-react";
import { api, logsChannel } from "../../api";
import { errCode, errMessage } from "../../api/gateway";
import { getState, toast, type DockTab } from "../../state/store";
import { ANSI, containerRun } from "../../lib/logs";
import { Button, IconButton } from "../../components/ui";
import { RESOURCES } from "../resources/catalog";
import { ownerOf } from "../../services/owners";
import { openWorkloadLogs } from "../../services/dock";
import type { KObject, WorkloadRef } from "../../api/types";
import { LogBody } from "./LogBody";

type LogsTab = Extract<DockTab, { kind: "logs" }>;
const MAX_LINES = 50_000;
const LOOK_MS = 3000;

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
  /** The pod is gone. `owner` is what created it, when it still exists. */
  const [gone, setGone] = useState<{ owner: WorkloadRef | null } | null>(null);
  const buf = useRef<string[]>([]);
  const tail = getState().settings?.logTailLines ?? 500;

  useEffect(() => {
    let id: string | null = null;
    let off: (() => void) | null = null;
    let cancelled = false;
    let timer = 0;
    let raf = 0;
    let owner: Promise<WorkloadRef | null> = Promise.resolve(null);
    buf.current = [];
    setLines([]);
    setState("loading");
    setError(null);
    setGone(null);
    const push = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (buf.current.length > MAX_LINES) buf.current = buf.current.slice(-MAX_LINES);
        setLines([...buf.current]);
      });
    };
    const look = () => api.get(tab.ctx, RESOURCES.pods.ref, tab.namespace, tab.pod);
    let last: { uid: string; restarts: number } | null = null;
    const remember = (p: KObject) => {
      const run = containerRun(p, container);
      last = { uid: p.metadata.uid, restarts: run?.restarts ?? -1 };
      owner = ownerOf(tab.ctx, p).catch(() => null);
    };

    const start = (since: number | null) =>
      api
        .logsStart(tab.ctx, tab.namespace, tab.pod, { container, tailLines: since == null ? tail : null, sinceSeconds: since, previous, timestamps, follow: true })
        .then((lid) => {
          if (cancelled) return api.logsStop(lid);
          id = lid;
          setState("streaming");
          setError(null);
          off = logsChannel.on(lid, (m) => {
            if (m.lines.length) {
              buf.current.push(...m.lines.map((l) => l.replace(ANSI, "")));
              push();
            }
            if (!m.done) return;
            off?.();
            id = null;
            setState(m.error ? "error" : "done");
            if (m.error) setError(m.error);
            if (!previous) again(Date.now());
          });
        })
        .catch((e) => {
          if (cancelled) return;
          setState("error");
          setError(errMessage(e));
          if (!previous) again(Date.now());
        });

    /** The stream ended: continues when the container restarts, when a pod with the same name comes back, or when only the connection dropped. */
    const again = (ended: number) => {
      timer = window.setTimeout(async () => {
        try {
          const p = await look();
          if (cancelled) return;
          setGone(null);
          const run = containerRun(p, container);
          const fresh = !last || last.uid !== p.metadata.uid || (run && run.restarts !== last.restarts);
          if (!run || (!fresh && !run.running)) return again(ended);
          const since = fresh ? null : Math.max(1, Math.ceil((Date.now() - ended) / 1000));
          remember(p);
          buf.current.push(fresh ? tr("── nova execução do container ──", "── new run of the container ──") : tr("── reconectado ──", "── reconnected ──"));
          start(since);
        } catch (e) {
          if (cancelled) return;
          if (errCode(e) === "not_found") {
            const o = await owner;
            if (cancelled) return;
            setError(null);
            setGone({ owner: o });
          }
          again(ended);
        }
      }, LOOK_MS);
    };

    look().then((p) => !cancelled && remember(p)).catch(() => {});
    start(null);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      off?.();
      if (id) api.logsStop(id);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [tab.ctx, tab.namespace, tab.pod, container, previous, timestamps, tail]);

  const shown = useMemo(() => {
    const q = query.toLowerCase();
    return (q ? lines.filter((l) => l.toLowerCase().includes(q)) : lines).map((text) => ({ text }));
  }, [lines, query]);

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
        <IconButton title={follow ? tr("Pausar rolagem", "Pause scrolling") : tr("Seguir o fim", "Follow the end")} onClick={() => setFollow(!follow)} active={follow}>
          {follow ? <Pause size={14} /> : <Play size={14} />}
        </IconButton>
        <IconButton title={tr("Quebrar linhas", "Wrap lines")} onClick={() => setWrap(!wrap)} active={wrap}><WrapText size={14} /></IconButton>
        <IconButton title={tr("Limpar", "Clear")} onClick={() => { buf.current = []; setLines([]); }}><Trash2 size={14} /></IconButton>
        <IconButton title={tr("Baixar log completo", "Download full log")} onClick={download}><Download size={14} /></IconButton>
      </div>
      {gone && (
        <div className="banner info logs-banner">
          <span>{tr("Este pod não existe mais.", "This pod no longer exists.")}</span>
          {gone.owner && <Button size="sm" onClick={() => openWorkloadLogs(tab.ctx, gone.owner!, tab.containers)}>{tr(`Seguir os logs de ${gone.owner.kind} ${gone.owner.name}`, `Follow the logs of ${gone.owner.kind} ${gone.owner.name}`)}</Button>}
        </div>
      )}
      <LogBody lines={shown} query={query} wrap={wrap} follow={follow} visible={visible}>
        {error && <div className="logs-error">{error}</div>}
        {state === "loading" && <div className="dim pad">{tr("carregando logs…", "loading logs…")}</div>}
      </LogBody>
    </div>
  );
}
