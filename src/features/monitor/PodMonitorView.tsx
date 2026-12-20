import { locale, tr } from "../../lib/i18n";
import { useEffect, useMemo, useState } from "react";
import { Activity, BellRing, Boxes, Cpu, HeartPulse, MemoryStick, Plus, RotateCcw, ScrollText, SquareTerminal, Trash2, X } from "lucide-react";
import { api } from "../../api";
import { errMessage } from "../../api/gateway";
import { useStore, type MonitorAlert } from "../../state/store";
import { alertText, entriesOf, entryKey, lastTermination, podKey, podResources, WATCH_KINDS, type WatchEntry, type WatchKind } from "../../lib/monitor";
import { podReady, podRestarts, podStatus } from "../../lib/status";
import { age, bytes, cores } from "../../lib/format";
import { changeWatch, clearAlerts, markAlertsSeen } from "../../services/monitor";
import { showDetail } from "../../services/navigation";
import { openLogs, openPodShell } from "../../services/dock";
import { handleError } from "../../services/sso";
import { Badge, Button, Empty, IconButton, Spinner } from "../../components/ui";
import { RESOURCES } from "../resources/catalog";
import { RANGES, sumSamples, type RangeId, type UsageHistory, type UsageSample } from "../../lib/usage";
import { clock, seriesColor, Sparkline, UsageChart, type ChartSeries, type Field } from "./UsageChart";
import type { KObject, Usage } from "../../api/types";

const DEF_OF: Record<WatchKind, string> = { Pod: "pods", Deployment: "deployments", StatefulSet: "statefulsets", DaemonSet: "daemonsets" };

export function PodMonitorView() {
  const ctx = useStore((s) => s.active)!;
  const keys = useStore((s) => s.settings?.watchedPods?.[ctx] ?? []);
  const data = useStore((s) => s.monitor[ctx] ?? {});
  const alerts = useStore((s) => s.alerts.filter((a) => a.ctx === ctx));
  const [adding, setAdding] = useState(false);
  const entries = entriesOf(keys);

  useEffect(() => {
    markAlertsSeen(ctx);
  }, [ctx, alerts.length]);

  const parts = Object.values(data);
  const pods = parts.flatMap((p) => p.pods).sort((a, b) => podKey(a).localeCompare(podKey(b), locale, { numeric: true }));
  const usage: Record<string, Usage> = Object.assign({}, ...parts.map((p) => p.usage ?? {}));
  const loading = parts.length < new Set(entries.map((e) => e.namespace)).size || parts.some((p) => p.loading);
  const errors = [...new Set(parts.map((p) => p.error).filter(Boolean))] as string[];
  const noMetrics = parts.length > 0 && parts.every((p) => p.metricsError);

  const problems = pods.filter((p) => podStatus(p).tone === "bad").length;
  const warnings = pods.filter((p) => podStatus(p).tone === "warn").length;
  const restarts = pods.reduce((n, p) => n + podRestarts(p), 0);
  const cpu = pods.reduce((n, p) => n + (usage[podKey(p)]?.cpu ?? 0), 0);
  const mem = pods.reduce((n, p) => n + (usage[podKey(p)]?.memory ?? 0), 0);

  const hist = useStore((s) => s.usageHistory[ctx] ?? NO_HISTORY);
  const [range, setRange] = useState<RangeId>("15m");
  const now = useNow(5000);
  const from = now - RANGES.find((r) => r.id === range)!.ms;

  return (
    <div className="view scroll monitor">
      <div className="view-head">
        <div>
          <h1>{tr("Monitor de pods", "Pod monitor")}</h1>
          <div className="sub">{tr("Status e métricas dos pods que você escolheu. O Lumen avisa quando aparece um erro, em qualquer tela.", "Status and metrics of the pods you chose. Lumen tells you when an error shows up, on any page.")}</div>
        </div>
        <div className="spacer" />
        <Button variant="primary" icon={<Plus size={14} />} onClick={() => setAdding((x) => !x)}>{tr("Adicionar", "Add")}</Button>
      </div>

      {adding && <AddWatch ctx={ctx} onDone={() => setAdding(false)} />}

      {!entries.length ? (
        !adding && (
          <Empty icon={<HeartPulse size={30} />} title={tr("Nenhum pod no monitor", "No pods in the monitor")}>
            <p>{tr("Escolha pods, Deployments, StatefulSets ou DaemonSets para acompanhar. Com um workload, os pods novos de cada rollout entram sozinhos.", "Choose pods, Deployments, StatefulSets or DaemonSets to follow. With a workload, the new pods of each rollout come in by themselves.")}</p>
            <p>{tr("Também dá para usar a ação “Monitorar” no menu de cada item, nas listas de Workloads.", "You can also use the “Monitor” action in the menu of each item, in the Workloads lists.")}</p>
            <Button variant="primary" icon={<Plus size={14} />} onClick={() => setAdding(true)}>{tr("Adicionar ao monitor", "Add to the monitor")}</Button>
          </Empty>
        )
      ) : (
        <>
          <div className="chips">
            {entries.map((e) => (
              <span key={entryKey(e)} className="chip">
                <span className="dim">{e.kind === "Pod" ? "pod" : e.kind}</span> {e.namespace}/{e.name}
                <button className="chip-x" title={tr("Tirar do monitor", "Remove from the monitor")} aria-label={tr("Tirar do monitor", "Remove from the monitor")} onClick={() => changeWatch(ctx, [], [e]).catch((x) => handleError(x))}><X size={11} /></button>
              </span>
            ))}
          </div>

          {errors.map((e) => <div key={e} className="banner warn">{e}</div>)}
          {noMetrics && <div className="banner info">{tr("Uso de CPU e memória indisponível (metrics-server não respondeu). Status e reinícios continuam sendo acompanhados.", "CPU and memory usage unavailable (metrics-server didn't respond). Status and restarts are still followed.")}</div>}

          <div className="stat-grid">
            <Stat icon={<Boxes size={18} />} label="Pods" value={String(pods.length)} hint={tr(`${pods.length - problems - warnings} saudáveis`, `${pods.length - problems - warnings} healthy`)} tone={problems ? "bad" : warnings ? "warn" : pods.length ? "ok" : undefined} />
            <Stat icon={<Activity size={18} />} label={tr("Com problema", "With problems")} value={String(problems)} hint={warnings ? tr(`+${warnings} em alerta`, `+${warnings} warning`) : undefined} tone={problems ? "bad" : warnings ? "warn" : "ok"} />
            <Stat icon={<RotateCcw size={18} />} label={tr("Reinícios", "Restarts")} value={String(restarts)} />
            <Stat icon={<Cpu size={18} />} label={tr("CPU em uso", "CPU in use")} value={noMetrics ? "—" : cores(cpu)} hint={noMetrics ? undefined : tr("núcleos", "cores")} />
            <Stat icon={<MemoryStick size={18} />} label={tr("Memória em uso", "Memory in use")} value={noMetrics ? "—" : bytes(mem, 1)} />
          </div>

          {pods.length > 0 && <UsageBoard pods={pods} hist={hist} range={range} onRange={setRange} from={from} to={now} noMetrics={noMetrics} />}

          <div className="monitor-body">
            <div className="pod-cards">
              {loading && !pods.length && <div className="pad"><Spinner /></div>}
              {!loading && !pods.length && <Empty title={tr("Nenhum pod encontrado", "No pods found")}>{tr("Os itens do monitor não têm pods agora.", "The items in the monitor have no pods right now.")}</Empty>}
              {pods.map((p, i) => <PodCard key={p.metadata.uid} ctx={ctx} pod={p} usage={usage[podKey(p)]} samples={hist[podKey(p)] ?? EMPTY} slot={slotOf(i, pods.length)} from={from} to={now} />)}
            </div>
            <AlertFeed ctx={ctx} alerts={alerts} />
          </div>
        </>
      )}
    </div>
  );
}

function PodCard({ ctx, pod, usage, samples, slot, from, to }: { ctx: string; pod: KObject; usage?: Usage; samples: UsageSample[]; slot: number; from: number; to: number }) {
  const st = podStatus(pod);
  const res = podResources(pod);
  const last = lastTermination(pod);
  const restarts = podRestarts(pod);
  return (
    <div className={`card pod-card ${st.tone}`} onClick={() => showDetail(RESOURCES.pods.ref, pod)}>
      <div className="row">
        <Badge tone={st.tone}>{st.text}</Badge>
        <span className="pod-name clip" title={pod.metadata.name}>{pod.metadata.name}</span>
      </div>
      <div className="pod-facts small dim">
        <span>{pod.metadata.namespace}</span>
        <span>{tr("pronto", "ready")} <b className="mono">{podReady(pod)}</b></span>
        <span className={restarts ? "warn-text" : ""}>{tr("reinícios", "restarts")} <b className="mono">{restarts}</b></span>
        <span>{age(pod.metadata.creationTimestamp)}</span>
        {pod.spec?.nodeName && <span className="clip" title={pod.spec.nodeName}>{pod.spec.nodeName}</span>}
      </div>
      <div className="pod-bars">
        <Bar label="CPU" field="cpu" used={usage?.cpu} limit={res.cpuLimit} request={res.cpuRequest} fmt={cores} samples={samples} slot={slot} from={from} to={to} />
        <Bar label={tr("Memória", "Memory")} field="memory" used={usage?.memory} limit={res.memLimit} request={res.memRequest} fmt={(n) => bytes(n, 0)} samples={samples} slot={slot} from={from} to={to} />
      </div>
      {last && <div className="small dim">{tr("Última parada: ", "Last stop: ")}<span className={last === "Completed" ? "" : "bad-text"}>{last}</span></div>}
      <div className="row gap4 pod-actions" onClick={(e) => e.stopPropagation()}>
        <Button size="sm" variant="ghost" icon={<ScrollText size={13} />} onClick={() => openLogs(ctx, pod)}>Logs</Button>
        <Button size="sm" variant="ghost" icon={<SquareTerminal size={13} />} onClick={() => openPodShell(ctx, pod)}>Shell</Button>
      </div>
    </div>
  );
}

/** Usage against the limit, or the request when there is no limit, and how it went lately. */
function Bar({ label, field, used: current, limit, request, fmt, samples, slot, from, to }: { label: string; field: Field; used?: number; limit: number; request: number; fmt: (n: number) => string; samples: UsageSample[]; slot: number; from: number; to: number }) {
  const [hover, setHover] = useState<UsageSample | null>(null);
  const used = hover ? hover[field] : current;
  const max = limit || request;
  const p = used != null && max ? Math.min(100, (used / max) * 100) : 0;
  const tone = p > 90 ? "bad" : p > 70 ? "warn" : "ok";
  const of = limit ? tr("do limite", "of the limit") : request ? tr("do request", "of the request") : tr("sem limite", "no limit");
  return (
    <div className="pod-bar">
      <div className="row small">
        <span className="dim">{label}</span>
        <div className="spacer" />
        {hover && <span className="dim">{clock(hover.t, true)}</span>}
        <span className="mono">{used == null ? "—" : fmt(used)}</span>
        <span className="dim">{max ? `${Math.round(p)}% ${of}` : of}</span>
      </div>
      <div className="meter-track"><div className={`meter-fill ${tone}`} style={{ width: `${max ? p : 0}%` }} /></div>
      {samples.length > 1 && <Sparkline samples={samples} field={field} from={from} to={to} slot={slot} max={0} onHover={setHover} />}
    </div>
  );
}

const EMPTY: UsageSample[] = [];
const NO_HISTORY: UsageHistory = {};
/** Past this many pods, the last color is "the others", added together. */
const SLOTS = 8;
const slotOf = (i: number, n: number) => (n > SLOTS && i >= SLOTS - 1 ? SLOTS : i + 1);

/** The current time, moving every `ms`, so the charts slide even between points. */
function useNow(ms: number): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

const RANGE_LABEL: Record<RangeId, string> = { "5m": "5 min", "15m": "15 min", "30m": "30 min", "1h": "1 h" };

/** CPU and memory of the watched pods over time, with a legend to show, hide and highlight each pod. */
function UsageBoard({ pods, hist, range, onRange, from, to, noMetrics }: { pods: KObject[]; hist: UsageHistory; range: RangeId; onRange: (r: RangeId) => void; from: number; to: number; noMetrics: boolean }) {
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [focus, setFocus] = useState<string | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const others = pods.length > SLOTS ? pods.slice(SLOTS - 1) : [];
  const named = others.length ? pods.slice(0, SLOTS - 1) : pods;
  const OTHERS = "\u0000others";
  const legend = [
    ...named.map((p, i) => ({ key: podKey(p), label: p.metadata.name, slot: i + 1 })),
    ...(others.length ? [{ key: OTHERS, label: tr(`Outros ${others.length} pods`, `Other ${others.length} pods`), slot: SLOTS }] : []),
  ];
  const othersSamples = useMemo(() => sumSamples(others.map((p) => hist[podKey(p)] ?? EMPTY)), [others.map(podKey).join(), hist]);
  const series = (field: Field): ChartSeries[] =>
    legend
      .filter((l) => !hidden.has(l.key))
      .map((l) => {
        if (l.key === OTHERS) return { ...l, samples: othersSamples };
        const pod = named.find((p) => podKey(p) === l.key)!;
        const r = podResources(pod);
        return { ...l, samples: hist[l.key] ?? EMPTY, limit: field === "cpu" ? r.cpuLimit : r.memLimit };
      });
  const toggle = (k: string) => setHidden((s) => {
    const x = new Set(s);
    x.has(k) ? x.delete(k) : x.add(k);
    return x;
  });
  const empty = noMetrics
    ? tr("Sem dados: o metrics-server não respondeu.", "No data: metrics-server didn't respond.")
    : hidden.size >= legend.length
      ? tr("Todos os pods estão escondidos. Clique num pod na legenda para mostrar.", "Every pod is hidden. Click a pod in the legend to show it.")
      : tr("Coletando… o primeiro ponto aparece em até 15 segundos. O histórico vale enquanto o Lumen estiver aberto.", "Collecting… the first point shows up within 15 seconds. The history lasts while Lumen is open.");

  return (
    <div className="usage-board">
      <div className="row gap6 wrap usage-filters">
        <div className="seg" role="group" aria-label={tr("Período", "Period")}>
          {RANGES.map((r) => (
            <button key={r.id} className={r.id === range ? "on" : ""} aria-pressed={r.id === range} onClick={() => onRange(r.id)}>{RANGE_LABEL[r.id]}</button>
          ))}
        </div>
        <div className="legend">
          {legend.map((l) => (
            <button
              key={l.key}
              className={`legend-item ${hidden.has(l.key) ? "off" : ""}`}
              aria-pressed={!hidden.has(l.key)}
              title={hidden.has(l.key) ? tr("Mostrar no gráfico", "Show in the chart") : tr("Esconder do gráfico", "Hide from the chart")}
              onClick={() => toggle(l.key)}
              onMouseEnter={() => !hidden.has(l.key) && setFocus(l.key)}
              onMouseLeave={() => setFocus(null)}
              onFocus={() => !hidden.has(l.key) && setFocus(l.key)}
              onBlur={() => setFocus(null)}
            >
              <span className="key" style={{ background: seriesColor(l.slot) }} />
              <span className="clip">{l.label}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="usage-charts">
        <UsageChart title={tr("CPU", "CPU")} icon={<Cpu size={15} />} field="cpu" series={series("cpu")} from={from} to={to} fmt={cores} hover={hover} onHover={setHover} focus={focus} empty={empty} />
        <UsageChart title={tr("Memória", "Memory")} icon={<MemoryStick size={15} />} field="memory" series={series("memory")} from={from} to={to} fmt={(n) => bytes(n, n >= 1024 ** 3 ? 1 : 0)} hover={hover} onHover={setHover} focus={focus} empty={empty} />
      </div>
    </div>
  );
}

function AlertFeed({ ctx, alerts }: { ctx: string; alerts: MonitorAlert[] }) {
  return (
    <div className="card alert-feed">
      <div className="row">
        <h3><BellRing size={15} /> {tr("Alertas", "Alerts")}</h3>
        <div className="spacer" />
        {alerts.length > 0 && <IconButton title={tr("Limpar alertas", "Clear alerts")} onClick={() => clearAlerts(ctx)}><Trash2 size={14} /></IconButton>}
      </div>
      {!alerts.length && <div className="dim small">{tr("Nada por enquanto. Quando um pod quebrar, reiniciar, deixar de ficar pronto, chegar perto do limite de memória ou receber um evento de aviso, aparece aqui e numa notificação.", "Nothing so far. When a pod breaks, restarts, stops being ready, gets close to its memory limit or gets a warning event, it shows up here and in a notification.")}</div>}
      <div className="events">
        {alerts.map((a) => {
          const t = alertText(a);
          return (
            <div key={a.id} className={`event ${a.tone}`}>
              <div className="row">
                <Badge tone={a.tone}>{a.tone === "bad" ? tr("erro", "error") : a.tone === "warn" ? tr("aviso", "warning") : "ok"}</Badge>
                <span className="mono small clip">{a.pod}</span>
                <div className="spacer" />
                <span className="dim small">{new Date(a.at).toLocaleTimeString(locale, { timeStyle: "short" })}</span>
              </div>
              <div className="small">{tr(t.pt, t.en)}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function AddWatch({ ctx, onDone }: { ctx: string; onDone: () => void }) {
  const namespaces = useStore((s) => s.namespaces[ctx] ?? []);
  const selected = useStore((s) => s.selectedNs[ctx] ?? []);
  const [kind, setKind] = useState<WatchKind>("Deployment");
  const [ns, setNs] = useState(selected[0] ?? (namespaces.includes("default") ? "default" : namespaces[0] ?? ""));
  const [items, setItems] = useState<KObject[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!ns) return;
    let alive = true;
    setItems(null);
    setError(null);
    setPicked(new Set());
    api.list(ctx, RESOURCES[DEF_OF[kind]].ref, ns)
      .then((l) => alive && setItems(l.sort((a, b) => a.metadata.name.localeCompare(b.metadata.name, locale, { numeric: true }))))
      .catch((e) => alive && setError(errMessage(e)));
    return () => {
      alive = false;
    };
  }, [ctx, kind, ns]);

  const toggle = (n: string) => setPicked((s) => {
    const x = new Set(s);
    x.has(n) ? x.delete(n) : x.add(n);
    return x;
  });
  const add = async () => {
    setBusy(true);
    try {
      const list: WatchEntry[] = [...picked].map((name) => ({ kind, namespace: ns, name }));
      await changeWatch(ctx, list);
      onDone();
    } catch (e) {
      handleError(e);
    } finally {
      setBusy(false);
    }
  };
  const status = useMemo(() => (o: KObject) => (kind === "Pod" ? podStatus(o) : null), [kind]);

  return (
    <div className="card add-watch">
      <div className="row gap6 wrap">
        <select className="select sm" value={kind} onChange={(e) => setKind(e.target.value as WatchKind)} aria-label={tr("Tipo", "Kind")}>
          {WATCH_KINDS.map((k) => <option key={k} value={k}>{RESOURCES[DEF_OF[k]].title}</option>)}
        </select>
        {namespaces.length ? (
          <select className="select sm" value={ns} onChange={(e) => setNs(e.target.value)} aria-label="Namespace">
            {namespaces.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        ) : (
          <input className="input sm" placeholder="namespace" defaultValue={ns} onBlur={(e) => setNs(e.target.value.trim())} aria-label="Namespace" />
        )}
        <div className="spacer" />
        <Button size="sm" onClick={onDone}>{tr("Cancelar", "Cancel")}</Button>
        <Button size="sm" variant="primary" busy={busy} disabled={!picked.size} onClick={add}>{picked.size ? tr(`Monitorar ${picked.size}`, `Monitor ${picked.size}`) : tr("Monitorar", "Monitor")}</Button>
      </div>
      {error && <div className="banner warn">{error}</div>}
      {!error && !items && ns && <Spinner small />}
      {items && !items.length && <div className="dim small">{tr("Nada deste tipo neste namespace.", "Nothing of this kind in this namespace.")}</div>}
      {items && items.length > 0 && (
        <div className="pick-list">
          {items.map((o) => {
            const st = status(o);
            return (
              <label key={o.metadata.uid} className="pick">
                <input type="checkbox" checked={picked.has(o.metadata.name)} onChange={() => toggle(o.metadata.name)} />
                <span className="mono small clip">{o.metadata.name}</span>
                {st && <Badge tone={st.tone}>{st.text}</Badge>}
              </label>
            );
          })}
        </div>
      )}
      {kind === "Pod" && <div className="dim small">{tr("Dica: um pod some quando o Deployment faz rollout. Para acompanhar sempre, monitore o Deployment.", "Tip: a pod goes away when its Deployment rolls out. To keep following it, monitor the Deployment.")}</div>}
    </div>
  );
}

function Stat({ icon, label, value, hint, tone }: { icon: React.ReactNode; label: string; value: string; hint?: string; tone?: "ok" | "warn" | "bad" }) {
  return (
    <div className={`stat ${tone ?? ""}`}>
      <div className="stat-icon">{icon}</div>
      <div>
        <div className="stat-label">{label}</div>
        <div className="stat-value">{value} {hint && <span className="stat-hint">{hint}</span>}</div>
      </div>
    </div>
  );
}
