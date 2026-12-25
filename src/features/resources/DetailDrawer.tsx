import { tr } from "../../lib/i18n";
import { useEffect, useState } from "react";
import { Copy, Eye, EyeOff, Folder, Network, ScrollText, SquareTerminal, X } from "lucide-react";
import { api } from "../../api";
import { errMessage } from "../../api/gateway";
import { setState, toast, useStore } from "../../state/store";
import { usePoll, useWatch } from "../../services/useWatch";
import { actionsFor } from "./objectActions";
import { LOG_KINDS, openFiles, openLogs, openPodShell } from "../../services/dock";
import { showDetail } from "../../services/navigation";
import { startForward } from "../../services/forwards";
import { Labels, ContainerDots, RESOURCES } from "./catalog";
import { age, bytes, cores, cpuCores, memBytes, shortTime } from "../../lib/format";
import { conditionTone, nodeStatus, podStatus, workloadReady } from "../../lib/status";
import { Badge, Button, Empty, IconButton, KV, Meter, Spinner, Tabs } from "../../components/ui";
import { isGitops } from "../../lib/gitops";
import { GitopsSection } from "../gitops/GitopsSection";
import { UsageHistory } from "../metrics/UsageHistory";
import { YamlEditor } from "../../components/YamlEditor";
import type { KObject, ResourceRef } from "../../api/types";

export function DetailDrawer() {
  const detail = useStore((s) => s.detail);
  const ctx = useStore((s) => s.active);
  const [tab, setTab] = useState<"overview" | "yaml" | "events">("overview");
  const { data: obj, error } = usePoll(
    detail && ctx ? () => api.get(ctx, detail.ref, detail.namespace, detail.name) : null,
    4000,
    [ctx, detail?.ref.plural, detail?.namespace, detail?.name],
  );
  useEffect(() => setTab("overview"), [detail?.name, detail?.ref.kind]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && !document.querySelector(".modal") && setState({ detail: null });
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);
  if (!detail || !ctx) return null;
  const current = obj && obj.metadata.name === detail.name ? obj : null;

  return (
    <aside className="drawer" aria-label={tr("Detalhes", "Details")}>
      <div className="drawer-head">
        <div className="drawer-title">
          <div className="kind">{detail.ref.kind}</div>
          <div className="name">{detail.name}</div>
          {detail.namespace && <div className="dim small">namespace {detail.namespace}</div>}
        </div>
        <IconButton title={tr("Fechar (Esc)", "Close (Esc)")} onClick={() => setState({ detail: null })}><X size={16} /></IconButton>
      </div>
      {current && (
        <div className="drawer-actions">
          {actionsFor(ctx, detail.ref, current).map((a) => (
            <Button key={a.id} size="sm" variant={a.danger ? "danger" : "ghost"} icon={a.icon} onClick={a.run}>{a.label}</Button>
          ))}
        </div>
      )}
      <Tabs value={tab} onChange={setTab} items={[{ id: "overview", label: tr("Visão geral", "Overview") }, { id: "yaml", label: "YAML" }, { id: "events", label: tr("Eventos", "Events") }]} />
      <div className="drawer-body">
        {!current && !error && <div className="pad"><Spinner /></div>}
        {error && !current && <Empty title={tr("Não consegui carregar", "Couldn't load")}>{error}</Empty>}
        {current && tab === "overview" && <Overview ctx={ctx} r={detail.ref} o={current} />}
        {current && tab === "yaml" && <YamlTab ctx={ctx} r={detail.ref} o={current} />}
        {current && tab === "events" && <EventsTab ctx={ctx} o={current} />}
      </div>
    </aside>
  );
}

function Overview({ ctx, r, o }: { ctx: string; r: ResourceRef; o: KObject }) {
  return (
    <div className="sections">
      <KindSection ctx={ctx} r={r} o={o} />
      <ObjectHistory ctx={ctx} kind={r.kind} o={o} />
      <Section title={tr("Metadados", "Metadata")}>
        <KV k={tr("Criado", "Created")}>{shortTime(o.metadata.creationTimestamp)} <span className="dim">({age(o.metadata.creationTimestamp)})</span></KV>
        <KV k="UID"><span className="mono small">{o.metadata.uid}</span></KV>
        {o.metadata.ownerReferences?.length ? (
          <KV k={tr("Dono", "Owner")}>
            {o.metadata.ownerReferences.map((ow) => <OwnerLink key={ow.uid} ctx={ctx} ns={o.metadata.namespace} kind={ow.kind} name={ow.name} />)}
          </KV>
        ) : null}
        {o.metadata.labels && <KV k="Labels"><Labels labels={o.metadata.labels} /></KV>}
        {o.metadata.annotations && (
          <KV k={tr("Anotações", "Annotations")}>
            <div className="annotations">
              {Object.entries(o.metadata.annotations).filter(([k]) => k !== "kubectl.kubernetes.io/last-applied-configuration").map(([k, v]) => (
                <div key={k} className="anno"><span className="mono small">{k}</span><span className="small dim clip2">{v}</span></div>
              ))}
            </div>
          </KV>
        )}
      </Section>
      {o.status?.conditions?.length ? (
        <Section title={tr("Condições", "Conditions")}>
          <div className="conds">
            {o.status.conditions.map((c: any) => (
              <div key={c.type} className="cond" title={c.message ?? ""}>
                <Badge tone={conditionTone(c)}>{c.type}</Badge>
                <span className="small dim">{c.reason ?? ""} {c.lastTransitionTime ? `· ${age(c.lastTransitionTime)}` : ""}</span>
              </div>
            ))}
          </div>
        </Section>
      ) : null}
    </div>
  );
}

function ObjectHistory({ ctx, kind, o }: { ctx: string; kind: string; o: KObject }) {
  const { name, namespace = "" } = o.metadata;
  if (kind === "Pod") return <UsageHistory ctx={ctx} target={{ type: "pod", namespace, name }} />;
  if (kind === "Node") return <UsageHistory ctx={ctx} target={{ type: "node", name }} />;
  if (LOG_KINDS.includes(kind)) return <UsageHistory ctx={ctx} target={{ type: "workload", namespace, kind, name }} />;
  return null;
}

function OwnerLink({ ctx: _ctx, ns, kind, name }: { ctx: string; ns?: string; kind: string; name: string }) {
  const def = Object.values(RESOURCES).find((d) => d.ref.kind === kind);
  return (
    <button className="link" disabled={!def} onClick={() => def && showDetail(def.ref, { metadata: { name, namespace: ns, uid: "" } } as KObject)}>
      {kind}/{name}
    </button>
  );
}

function Section({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <section className="section">
      <div className="section-head"><h3>{title}</h3>{right}</div>
      {children}
    </section>
  );
}

function KindSection({ ctx, r, o }: { ctx: string; r: ResourceRef; o: KObject }) {
  if (isGitops(r)) return <GitopsSection ctx={ctx} r={r} o={o} />;
  switch (r.kind) {
    case "Pod":
      return <PodSection ctx={ctx} o={o} />;
    case "Deployment":
    case "StatefulSet":
    case "DaemonSet":
    case "ReplicaSet":
    case "Job":
      return <WorkloadSection ctx={ctx} o={o} />;
    case "Node":
      return <NodeSection ctx={ctx} o={o} />;
    case "Service":
      return <ServiceSection ctx={ctx} o={o} />;
    case "ConfigMap":
      return <DataSection o={o} secret={false} />;
    case "Secret":
      return <DataSection o={o} secret />;
    case "CronJob":
      return (
        <Section title={tr("Agenda", "Schedule")}>
          <KV k="Cron"><span className="mono">{o.spec?.schedule}</span>{o.spec?.timeZone && <span className="dim"> ({o.spec.timeZone})</span>}</KV>
          <KV k={tr("Suspenso", "Suspended")}>{o.spec?.suspend ? tr("sim", "yes") : tr("não", "no")}</KV>
          <KV k={tr("Última", "Last run")}>{o.status?.lastScheduleTime ? `${shortTime(o.status.lastScheduleTime)} (${age(o.status.lastScheduleTime)})` : "—"}</KV>
          <KV k={tr("Concorrência", "Concurrency")}>{o.spec?.concurrencyPolicy ?? "Allow"}</KV>
        </Section>
      );
    case "Ingress":
      return (
        <Section title={tr("Regras", "Rules")}>
          {(o.spec?.rules ?? []).map((rule: any, i: number) => (
            <div key={i} className="rule">
              <div className="mono">{rule.host ?? "*"}</div>
              {(rule.http?.paths ?? []).map((p: any, j: number) => (
                <div key={j} className="small dim mono">{p.path ?? "/"} → {p.backend?.service?.name}:{p.backend?.service?.port?.number ?? p.backend?.service?.port?.name}</div>
              ))}
            </div>
          ))}
        </Section>
      );
    default:
      return null;
  }
}

function PodSection({ ctx, o }: { ctx: string; o: KObject }) {
  const st = podStatus(o);
  const all = [...(o.spec?.initContainers ?? []).map((c: any) => ({ ...c, init: true })), ...(o.spec?.containers ?? [])];
  const statuses = new Map([...(o.status?.initContainerStatuses ?? []), ...(o.status?.containerStatuses ?? [])].map((c: any) => [c.name, c]));
  return (
    <>
      <Section title="Pod" right={o.status?.containerStatuses?.length ? <ContainerDots pod={o} /> : null}>
        <KV k="Status"><Badge tone={st.tone}>{st.text}</Badge></KV>
        <KV k={tr("Nó", "Node")}>{o.spec?.nodeName ? <span className="mono">{o.spec.nodeName}</span> : "—"}</KV>
        <KV k={tr("IP do pod", "Pod IP")}><span className="mono">{o.status?.podIP ?? "—"}</span></KV>
        <KV k="QoS">{o.status?.qosClass}</KV>
        <KV k="Service account">{o.spec?.serviceAccountName}</KV>
      </Section>
      <Section title="Containers">
        {all.map((c: any) => {
          const s: any = statuses.get(c.name);
          const state = s?.state ? Object.keys(s.state)[0] : tr("sem status", "no status");
          return (
            <div key={c.name} className="container-card">
              <div className="row">
                <strong>{c.name}</strong>
                {c.init && <Badge tone="info">init</Badge>}
                <Badge tone={state === "running" ? (s?.ready ? "ok" : "warn") : state === "terminated" ? (s.state.terminated.exitCode === 0 ? "muted" : "bad") : state === "sem status" ? "muted" : "bad"}>
                  {state === "waiting" ? s.state.waiting.reason : state === "terminated" ? s.state.terminated.reason : state}
                </Badge>
                <div className="spacer" />
                <IconButton title="Logs" onClick={() => openLogs(ctx, o, c.name)}><ScrollText size={14} /></IconButton>
                {!c.init && <IconButton title="Shell" onClick={() => openPodShell(ctx, o, c.name)}><SquareTerminal size={14} /></IconButton>}
                {!c.init && <IconButton title={tr("Arquivos", "Files")} onClick={() => openFiles(ctx, o, c.name)}><Folder size={14} /></IconButton>}
              </div>
              <div className="mono small dim clip">{c.image}</div>
              <div className="small">
                {tr("reinícios ", "restarts ")}<span className="mono">{s?.restartCount ?? 0}</span>
                {s?.lastState?.terminated && <span className="dim">{tr(" · último fim: ", " · last exit: ")}{s.lastState.terminated.reason} ({s.lastState.terminated.exitCode})</span>}
              </div>
              {(c.resources?.requests || c.resources?.limits) && (
                <div className="small dim">
                  req {c.resources?.requests?.cpu ?? "—"} / {c.resources?.requests?.memory ?? "—"} · lim {c.resources?.limits?.cpu ?? "—"} / {c.resources?.limits?.memory ?? "—"}
                </div>
              )}
              {c.ports?.length ? (
                <div className="ports">
                  {c.ports.map((p: any) => (
                    <button key={p.containerPort} className="chip" title={tr("Abrir port-forward", "Open port-forward")} onClick={() => startForward(ctx, o.metadata.namespace!, "pod", o.metadata.name, p.containerPort)}>
                      <Network size={12} /> {p.name ? `${p.name} ` : ""}{p.containerPort}/{p.protocol ?? "TCP"}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
      </Section>
    </>
  );
}

function selectorString(sel?: Record<string, string>) {
  return Object.entries(sel ?? {}).map(([k, v]) => `${k}=${v}`).join(",");
}

function WorkloadSection({ ctx, o }: { ctx: string; o: KObject }) {
  const r = workloadReady(o);
  const sel = o.kind === "Job" ? { "batch.kubernetes.io/job-name": o.metadata.name } : o.spec?.selector?.matchLabels;
  const [pods, setPods] = useState<KObject[] | null>(null);
  useEffect(() => {
    if (!sel) return;
    let alive = true;
    const load = () => api.list(ctx, RESOURCES.pods.ref, o.metadata.namespace, selectorString(sel)).then((p) => alive && setPods(p)).catch(() => {});
    load();
    const t = setInterval(load, 5000);
    return () => {
      alive = false;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx, o.metadata.uid]);
  const images: string[] = (o.spec?.template?.spec?.containers ?? []).map((c: any) => c.image);
  return (
    <>
      <Section title={o.kind ?? "Workload"}>
        <KV k={tr("Prontos", "Ready")}><Badge tone={r.tone}>{r.text}</Badge></KV>
        {o.spec?.strategy?.type && <KV k={tr("Estratégia", "Strategy")}>{o.spec.strategy.type}</KV>}
        {sel && <KV k={tr("Seletor", "Selector")}><span className="mono small">{selectorString(sel)}</span></KV>}
        <KV k={tr("Imagens", "Images")}>{images.map((i) => <div key={i} className="mono small clip">{i}</div>)}</KV>
      </Section>
      <Section title={`Pods${pods ? ` (${pods.length})` : ""}`}>
        {!pods && <Spinner small />}
        {pods?.map((p) => {
          const s = podStatus(p);
          return (
            <div key={p.metadata.uid} className="pod-row" onClick={() => showDetail(RESOURCES.pods.ref, p)}>
              <span className="name-cell">{p.metadata.name}</span>
              <Badge tone={s.tone}>{s.text}</Badge>
              <span className="dim small mono">{age(p.metadata.creationTimestamp)}</span>
              <IconButton title="Logs" onClick={(e) => { e.stopPropagation(); openLogs(ctx, p); }}><ScrollText size={13} /></IconButton>
            </div>
          );
        })}
      </Section>
    </>
  );
}

function NodeSection({ ctx, o }: { ctx: string; o: KObject }) {
  const st = nodeStatus(o);
  const { data: m } = usePoll(() => api.nodeMetrics(ctx), 15000, [ctx]);
  const u = m?.[o.metadata.name];
  const info = o.status?.nodeInfo ?? {};
  const alloc = o.status?.allocatable ?? {};
  const pods = useWatch(ctx, RESOURCES.pods.ref, []);
  const onNode = pods.items.filter((p) => p.spec?.nodeName === o.metadata.name);
  return (
    <>
      <Section title={tr("Nó", "Node")}>
        <KV k="Status"><Badge tone={st.tone}>{st.text}</Badge></KV>
        <KV k={tr("Endereços", "Addresses")}>{(o.status?.addresses ?? []).map((a: any) => <div key={a.type + a.address} className="small"><span className="dim">{a.type}</span> <span className="mono">{a.address}</span></div>)}</KV>
        <KV k={tr("SO", "OS")}>{info.osImage} <span className="dim">({info.architecture})</span></KV>
        <KV k="Kernel"><span className="mono small">{info.kernelVersion}</span></KV>
        <KV k="Runtime"><span className="mono small">{info.containerRuntimeVersion}</span></KV>
        <KV k="Kubelet"><span className="mono small">{info.kubeletVersion}</span></KV>
        {o.spec?.taints?.length ? <KV k="Taints">{o.spec.taints.map((t: any) => <div key={t.key + t.effect} className="mono small">{t.key}{t.value ? `=${t.value}` : ""}:{t.effect}</div>)}</KV> : null}
      </Section>
      <Section title={tr("Recursos", "Resources")}>
        <Meter label="CPU" value={u?.cpu ?? 0} max={cpuCores(alloc.cpu)} fmt={cores} />
        <Meter label={tr("Memória", "Memory")} value={u?.memory ?? 0} max={memBytes(alloc.memory)} fmt={(n) => bytes(n, 1)} />
        <Meter label="Pods" value={onNode.length} max={parseInt(alloc.pods ?? "0")} fmt={(n) => String(Math.round(n))} />
        {!m && <div className="small dim">{tr("Uso real precisa do metrics-server.", "Actual usage requires metrics-server.")}</div>}
      </Section>
    </>
  );
}

function ServiceSection({ ctx, o }: { ctx: string; o: KObject }) {
  return (
    <Section title="Service">
      <KV k={tr("Tipo", "Type")}>{o.spec?.type}</KV>
      <KV k="Cluster IP"><span className="mono">{(o.spec?.clusterIPs ?? [o.spec?.clusterIP]).join(", ")}</span></KV>
      {o.spec?.selector && <KV k={tr("Seletor", "Selector")}><span className="mono small">{selectorString(o.spec.selector)}</span></KV>}
      <KV k={tr("Portas", "Ports")}>
        <div className="ports">
          {(o.spec?.ports ?? []).map((p: any) => (
            <button key={p.port} className="chip" disabled={!o.spec?.selector} title={o.spec?.selector ? tr("Abrir port-forward", "Open port-forward") : tr("Service sem selector", "Service has no selector")} onClick={() => startForward(ctx, o.metadata.namespace!, "service", o.metadata.name, p.port)}>
              <Network size={12} /> {p.name ? `${p.name} ` : ""}{p.port}→{p.targetPort}/{p.protocol ?? "TCP"}
            </button>
          ))}
        </div>
      </KV>
    </Section>
  );
}

function DataSection({ o, secret }: { o: KObject; secret: boolean }) {
  const [shown, setShown] = useState<Set<string>>(new Set());
  const entries = Object.entries(o.data ?? {});
  const decode = (v: string) => {
    try {
      return new TextDecoder().decode(Uint8Array.from(atob(v), (c) => c.charCodeAt(0)));
    } catch {
      return v;
    }
  };
  return (
    <Section title={tr(`Dados (${entries.length})`, `Data (${entries.length})`)}>
      {secret && <KV k={tr("Tipo", "Type")}><span className="mono small">{o.type}</span></KV>}
      {entries.map(([k, v]) => {
        const val = secret ? decode(v) : v;
        const open = !secret || shown.has(k);
        return (
          <div key={k} className="data-row">
            <div className="row">
              <span className="mono small strong">{k}</span>
              <div className="spacer" />
              {secret && (
                <IconButton title={open ? tr("Ocultar", "Hide") : tr("Mostrar", "Show")} onClick={() => setShown((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; })}>
                  {open ? <EyeOff size={13} /> : <Eye size={13} />}
                </IconButton>
              )}
              <IconButton title={tr("Copiar valor", "Copy value")} onClick={() => navigator.clipboard.writeText(val).then(() => toast("ok", tr("Copiado", "Copied")))}><Copy size={13} /></IconButton>
            </div>
            <pre className="data-val">{open ? val : "••••••••••••"}</pre>
          </div>
        );
      })}
      {!entries.length && <div className="dim small">{tr("Sem dados.", "No data.")}</div>}
    </Section>
  );
}

function YamlTab({ ctx, r, o }: { ctx: string; r: ResourceRef; o: KObject }) {
  const [text, setText] = useState<string | null>(null);
  const dark = useStore((s) => s.settings?.theme !== "light");
  useEffect(() => {
    api.yaml(ctx, r, o.metadata.namespace, o.metadata.name).then(setText).catch((e) => setText(`# ${errMessage(e)}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [o.metadata.resourceVersion]);
  if (text == null) return <div className="pad"><Spinner /></div>;
  return <div className="drawer-yaml"><YamlEditor value={text} readOnly dark={dark} /></div>;
}

function EventsTab({ ctx, o }: { ctx: string; o: KObject }) {
  const { data, error } = usePoll(() => api.events(ctx, o.metadata.namespace, o.metadata.uid), 5000, [o.metadata.uid]);
  if (error) return <Empty title={tr("Não consegui listar eventos", "Couldn't list events")}>{error}</Empty>;
  if (!data) return <div className="pad"><Spinner /></div>;
  if (!data.length) return <Empty title={tr("Nenhum evento recente", "No recent events")} />;
  const sorted = [...data].sort((a, b) => new Date(b.lastTimestamp ?? b.eventTime ?? 0).getTime() - new Date(a.lastTimestamp ?? a.eventTime ?? 0).getTime());
  return (
    <div className="events">
      {sorted.map((e) => (
        <div key={e.metadata.uid} className={`event ${e.type === "Warning" ? "warn" : ""}`}>
          <div className="row">
            <Badge tone={e.type === "Warning" ? "warn" : "muted"}>{e.reason}</Badge>
            <span className="dim small">{age(e.lastTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp)} {(e.count ?? 1) > 1 ? `· ${e.count}×` : ""}</span>
          </div>
          <div className="small">{e.message}</div>
        </div>
      ))}
    </div>
  );
}
