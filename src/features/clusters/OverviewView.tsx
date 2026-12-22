import { tr } from "../../lib/i18n";
import { AlertTriangle, Boxes, Cpu, MemoryStick, Server } from "lucide-react";
import { api } from "../../api";
import { useStore } from "../../state/store";
import { usePoll, useWatch } from "../../services/useWatch";
import { RESOURCES } from "../resources/catalog";
import { age, bytes, cores } from "../../lib/format";
import { showDetail } from "../../services/navigation";
import { UsageHistory } from "../metrics/UsageHistory";
import { Badge, Empty, Meter, Spinner } from "../../components/ui";

const CLUSTER = { type: "cluster" } as const;

export function OverviewView() {
  const ctx = useStore((s) => s.active)!;
  const status = useStore((s) => s.statuses[ctx]);
  const info = useStore((s) => s.contexts.find((c) => c.id === ctx));
  const { data: ov, error } = usePoll(() => api.overview(ctx), 15000, [ctx]);
  const events = useWatch(ctx, RESOURCES.events.ref, []);
  const warnings = events.items
    .filter((e) => e.type === "Warning")
    .sort((a, b) => new Date(b.lastTimestamp ?? b.eventTime ?? 0).getTime() - new Date(a.lastTimestamp ?? a.eventTime ?? 0).getTime())
    .slice(0, 40);

  return (
    <div className="view scroll">
      <div className="view-head">
        <div>
          <h1>{info?.alias || info?.name}</h1>
          <div className="sub mono">{info?.server} · {status?.version ?? ""} {status?.platform ? `· ${status.platform}` : ""}</div>
        </div>
      </div>
      {error && !ov && <Empty title={tr("Não consegui carregar o resumo", "Couldn't load the summary")}>{error}</Empty>}
      {!ov && !error && <div className="pad"><Spinner /></div>}
      {ov && (
        <>
          <div className="stat-grid">
            <Stat icon={<Server size={18} />} label={tr("Nós", "Nodes")} value={`${ov.nodesReady}/${ov.nodes}`} hint={tr("prontos", "ready")} tone={ov.nodesReady < ov.nodes ? "warn" : "ok"} />
            <Stat icon={<Boxes size={18} />} label="Pods" value={String(ov.pods)} hint={tr(`de ${Math.round(ov.podsCapacity)} possíveis`, `of ${Math.round(ov.podsCapacity)} possible`)} />
            <Stat icon={<Cpu size={18} />} label={tr("CPU alocável", "Allocatable CPU")} value={cores(ov.allocatable.cpu)} hint={tr("núcleos", "cores")} />
            <Stat icon={<MemoryStick size={18} />} label={tr("Memória alocável", "Allocatable memory")} value={bytes(ov.allocatable.memory, 0)} />
          </div>
          <div className="card-grid">
            <div className="card">
              <h3>CPU</h3>
              <Meter label={ov.usage ? tr("Uso", "Usage") : "Requests"} value={ov.usage?.cpu ?? ov.requests.cpu} max={ov.allocatable.cpu} fmt={cores}
                secondary={[{ label: "Requests", value: ov.requests.cpu }, { label: "Limits", value: ov.limits.cpu }]} />
            </div>
            <div className="card">
              <h3>{tr("Memória", "Memory")}</h3>
              <Meter label={ov.usage ? tr("Uso", "Usage") : "Requests"} value={ov.usage?.memory ?? ov.requests.memory} max={ov.allocatable.memory} fmt={(n) => bytes(n, 1)}
                secondary={[{ label: "Requests", value: ov.requests.memory }, { label: "Limits", value: ov.limits.memory }]} />
            </div>
            <div className="card">
              <h3>{tr("Pods por fase", "Pods by phase")}</h3>
              <div className="phases">
                {Object.entries(ov.podPhases).map(([k, v]) => (
                  <div key={k} className="phase">
                    <Badge tone={k === "Running" ? "ok" : k === "Pending" ? "warn" : k === "Failed" ? "bad" : "muted"}>{k}</Badge>
                    <span className="mono">{v}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
          {!ov.metricsAvailable && (
            <div className="banner info">{tr("Uso real de CPU e memória indisponível (metrics-server não respondeu). Mostrando requests e limits.", "Actual CPU and memory usage unavailable (metrics-server didn't respond). Showing requests and limits.")}</div>
          )}
        </>
      )}
      <UsageHistory ctx={ctx} target={CLUSTER} offer />
      <div className="card">
        <h3><AlertTriangle size={15} />{tr(" Alertas recentes", " Recent warnings")}</h3>
        {events.loading && <Spinner small />}
        {!events.loading && !warnings.length && <div className="dim small">{tr("Nenhum evento de aviso. Tudo calmo.", "No warning events. All quiet.")}</div>}
        <div className="events">
          {warnings.map((e) => (
            <div key={e.metadata.uid} className="event warn" onClick={() => {
              const def = Object.values(RESOURCES).find((d) => d.ref.kind === e.involvedObject?.kind);
              if (def) showDetail(def.ref, { metadata: { name: e.involvedObject.name, namespace: e.involvedObject.namespace, uid: "" } });
            }}>
              <div className="row">
                <Badge tone="warn">{e.reason}</Badge>
                <span className="mono small">{e.involvedObject?.kind}/{e.involvedObject?.name}</span>
                <span className="dim small">{e.metadata.namespace} · {age(e.lastTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp)}</span>
              </div>
              <div className="small">{e.message}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Stat({ icon, label, value, hint, tone }: { icon: React.ReactNode; label: string; value: string; hint?: string; tone?: "ok" | "warn" }) {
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
