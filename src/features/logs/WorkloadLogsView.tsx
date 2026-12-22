import { locale, tr } from "../../lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { Download, Pause, Play, Search, Trash2, WrapText } from "lucide-react";
import { api, logsChannel } from "../../api";
import { errMessage } from "../../api/gateway";
import { getState, toast, type DockTab } from "../../state/store";
import { ANSI, mergeLines, type LogLine } from "../../lib/logs";
import { seriesColor } from "../monitor/UsageChart";
import { IconButton } from "../../components/ui";
import { LogBody } from "./LogBody";

type LogsTab = Extract<DockTab, { kind: "logs" }>;
const MAX_LINES = 50_000;
const NONE: string[] = [];

const clock = (t: number) => new Date(t).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit", fractionalSecondDigits: 3 });

/** The logs of every pod of a workload in one list, by time. New pods join on their own. */
export function WorkloadLogsView({ tab, visible }: { tab: LogsTab; visible: boolean }) {
  const w = tab.workload!;
  const [container, setContainer] = useState("");
  const [pod, setPod] = useState("");
  const [follow, setFollow] = useState(true);
  const [timestamps, setTimestamps] = useState(false);
  const [wrap, setWrap] = useState(false);
  const [query, setQuery] = useState("");
  const [lines, setLines] = useState<LogLine[]>([]);
  const [sources, setSources] = useState<string[]>(NONE);
  const [live, setLive] = useState<number | null>(null);
  const [state, setState] = useState<"loading" | "streaming" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const buf = useRef<LogLine[]>([]);
  const tail = getState().settings?.logTailLines ?? 500;

  useEffect(() => {
    let id: string | null = null;
    let off: (() => void) | null = null;
    let cancelled = false;
    let raf = 0;
    buf.current = [];
    setLines([]);
    setSources(NONE);
    setLive(null);
    setPod("");
    setState("loading");
    setError(null);
    api
      .workloadLogsStart(tab.ctx, w, { container: container || null, tailLines: tail, previous: false, timestamps: true, follow: true })
      .then((lid) => {
        if (cancelled) return api.logsStop(lid);
        id = lid;
        off = logsChannel.on(lid, (m) => {
          if (m.error) setError(m.error);
          if (m.done) return setState("error");
          const o = m.origin;
          if (!o) return;
          setState("streaming");
          setLive(o.live);
          setSources((s) => (s.length === o.sources.length ? s : o.sources));
          if (!m.lines.length) return;
          if (!m.error) setError(null);
          buf.current = mergeLines(buf.current, m.lines.map((text, i) => ({ text: text.replace(ANSI, ""), at: o.at[i], from: o.from[i] })), MAX_LINES);
          raf ||= requestAnimationFrame(() => {
            raf = 0;
            setLines(buf.current);
          });
        });
      })
      .catch((e) => {
        if (cancelled) return;
        setState("error");
        setError(errMessage(e));
      });
    return () => {
      cancelled = true;
      off?.();
      if (id) api.logsStop(id);
      if (raf) cancelAnimationFrame(raf);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.ctx, w.namespace, w.kind, w.name, container, tail]);

  const pods = useMemo(() => [...new Set(sources.map((s) => s.split("/")[0]))], [sources]);
  const tags = useMemo(() => {
    const several = new Set(sources.map((s) => s.split("/")[1])).size > 1;
    return sources.map((s) => {
      const [p, c] = s.split("/");
      // The part that changes between the pods of a workload is the end of the name.
      const short = p.startsWith(`${w.name}-`) ? p.slice(w.name.length + 1) : p;
      return { pod: p, tag: several ? `${short}/${c}` : short, color: seriesColor((pods.indexOf(p) % 8) + 1) };
    });
  }, [sources, pods, w.name]);
  const shown = useMemo(() => {
    const q = query.toLowerCase();
    return lines
      .filter((l) => (!pod || tags[l.from]?.pod === pod) && (!q || l.text.toLowerCase().includes(q)))
      .map((l) => ({ text: timestamps ? `${clock(l.at)} ${l.text}` : l.text, tag: tags[l.from]?.tag, color: tags[l.from]?.color }));
  }, [lines, query, pod, tags, timestamps]);

  const download = async () => {
    const path = await save({ defaultPath: `${w.name}.log` });
    if (!path) return;
    try {
      await api.workloadLogsSave(tab.ctx, w, { container: container || null, previous: false, timestamps, follow: false }, path);
      toast("ok", tr("Log salvo", "Log saved"), path);
    } catch (e) {
      toast("bad", tr("Não consegui salvar o log", "Couldn't save the log"), errMessage(e));
    }
  };

  return (
    <div className="logs">
      <div className="logs-bar">
        <select value={pod} onChange={(e) => setPod(e.target.value)} className="select sm" title={tr("Pod", "Pod")}>
          <option value="">{tr("Todos os pods", "All pods")}</option>
          {pods.map((p) => <option key={p}>{p}</option>)}
        </select>
        {tab.containers.length > 1 && (
          <select value={container} onChange={(e) => setContainer(e.target.value)} className="select sm" title="Container">
            <option value="">{tr("Todos os containers", "All containers")}</option>
            {tab.containers.map((c) => <option key={c}>{c}</option>)}
          </select>
        )}
        <div className="search sm">
          <Search size={13} />
          <input placeholder={tr("Filtrar linhas", "Filter lines")} value={query} onChange={(e) => setQuery(e.target.value)} />
          {(query || pod) && <span className="dim small">{shown.length}</span>}
        </div>
        <label className="check"><input type="checkbox" checked={timestamps} onChange={(e) => setTimestamps(e.target.checked)} />{tr(" horário", " time")}</label>
        <div className="spacer" />
        <span className={`stream-dot ${state}`} title={state} />
        {live != null && <span className="dim small">{live} {live === 1 ? "pod" : "pods"} ·</span>}
        <span className="dim small">{lines.length.toLocaleString(locale)}{tr(" linhas", " lines")}</span>
        <IconButton title={follow ? tr("Pausar rolagem", "Pause scrolling") : tr("Seguir o fim", "Follow the end")} onClick={() => setFollow(!follow)} active={follow}>
          {follow ? <Pause size={14} /> : <Play size={14} />}
        </IconButton>
        <IconButton title={tr("Quebrar linhas", "Wrap lines")} onClick={() => setWrap(!wrap)} active={wrap}><WrapText size={14} /></IconButton>
        <IconButton title={tr("Limpar", "Clear")} onClick={() => { buf.current = []; setLines([]); }}><Trash2 size={14} /></IconButton>
        <IconButton title={tr("Baixar log dos pods atuais", "Download the log of the current pods")} onClick={download}><Download size={14} /></IconButton>
      </div>
      <LogBody lines={shown} query={query} wrap={wrap} follow={follow} visible={visible}>
        {error && <div className="logs-error">{error}</div>}
        {state === "loading" && <div className="dim pad">{tr("carregando logs…", "loading logs…")}</div>}
        {state === "streaming" && live === 0 && !lines.length && <div className="dim pad">{tr("Nenhum pod agora. Os próximos aparecem aqui.", "No pods right now. The next ones will show up here.")}</div>}
      </LogBody>
    </div>
  );
}
