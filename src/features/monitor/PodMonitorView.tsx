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

          <div className="monitor-body">
            <div className="pod-cards">
              {loading && !pods.length && <div className="pad"><Spinner /></div>}
              {!loading && !pods.length && <Empty title={tr("Nenhum pod encontrado", "No pods found")}>{tr("Os itens do monitor não têm pods agora.", "The items in the monitor have no pods right now.")}</Empty>}
              {pods.map((p) => <PodCard key={p.metadata.uid} ctx={ctx} pod={p} usage={usage[podKey(p)]} />)}
            </div>
            <AlertFeed ctx={ctx} alerts={alerts} />
          </div>
        </>
      )}
    </div>
  );
}

function PodCard({ ctx, pod, usage }: { ctx: string; pod: KObject; usage?: Usage }) {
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
      <Bar label="CPU" used={usage?.cpu} limit={res.cpuLimit} request={res.cpuRequest} fmt={cores} />
      <Bar label={tr("Memória", "Memory")} used={usage?.memory} limit={res.memLimit} request={res.memRequest} fmt={(n) => bytes(n, 0)} />
      {last && <div className="small dim">{tr("Última parada: ", "Last stop: ")}<span className={last === "Completed" ? "" : "bad-text"}>{last}</span></div>}
      <div className="row gap4 pod-actions" onClick={(e) => e.stopPropagation()}>
        <Button size="sm" variant="ghost" icon={<ScrollText size={13} />} onClick={() => openLogs(ctx, pod)}>Logs</Button>
        <Button size="sm" variant="ghost" icon={<SquareTerminal size={13} />} onClick={() => openPodShell(ctx, pod)}>Shell</Button>
      </div>
    </div>
  );
}

/** Usage against the limit, or the request when there is no limit. */
function Bar({ label, used, limit, request, fmt }: { label: string; used?: number; limit: number; request: number; fmt: (n: number) => string }) {
  const max = limit || request;
  const p = used != null && max ? Math.min(100, (used / max) * 100) : 0;
  const tone = p > 90 ? "bad" : p > 70 ? "warn" : "ok";
  const of = limit ? tr("do limite", "of the limit") : request ? tr("do request", "of the request") : tr("sem limite", "no limit");
  return (
    <div className="pod-bar">
      <div className="row small">
        <span className="dim">{label}</span>
        <div className="spacer" />
        <span className="mono">{used == null ? "—" : fmt(used)}</span>
        <span className="dim">{max ? `${Math.round(p)}% ${of}` : of}</span>
      </div>
      <div className="meter-track"><div className={`meter-fill ${tone}`} style={{ width: `${max ? p : 0}%` }} /></div>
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
