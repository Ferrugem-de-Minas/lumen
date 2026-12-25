import { gitopsSource, gitopsState, isArgo, managedBy } from "../../lib/gitops";
import { shortTime } from "../../lib/format";
import { tr } from "../../lib/i18n";
import { showDetail } from "../../services/navigation";
import { useStore } from "../../state/store";
import { Badge, KV } from "../../components/ui";
import { RESOURCES } from "../resources/catalog";
import type { KObject, ResourceRef } from "../../api/types";

/** The part of the detail panel that is only for Argo CD and Flux. */
export function GitopsSection({ ctx, r, o }: { ctx: string; r: ResourceRef; o: KObject }) {
  const found = useStore((s) => s.apiResources[ctx]);
  const st = gitopsState(r, o);
  const managed = managedBy(r, o);
  const refOf = (group: string, kind: string) => Object.values(RESOURCES).find((d) => d.ref.kind === kind && d.ref.group === group)?.ref ?? found?.find((x) => x.kind === kind && x.group === group);
  const op = o.status?.operationState;
  return (
    <>
      <section className="section">
        <div className="section-head"><h3>{isArgo(r) ? "Argo CD" : "Flux"}</h3></div>
        <KV k="Status"><Badge tone={st.tone}>{st.text}</Badge>{st.sync && <> <Badge tone={st.sync === "Synced" ? "ok" : "warn"}>{st.sync}</Badge></>}</KV>
        {st.message && <KV k={tr("Mensagem", "Message")}><span className="small prewrap">{st.message}</span></KV>}
        <KV k={tr("Origem", "Source")}><span className="mono small prewrap">{gitopsSource(r, o) || "—"}</span></KV>
        <KV k={tr("Revisão", "Revision")}><span className="mono small">{st.revision || "—"}</span></KV>
        {isArgo(r) && <KV k={tr("Sincronização automática", "Automatic sync")}>{st.paused ? tr("não", "no") : tr("sim", "yes")}</KV>}
        {op?.finishedAt && <KV k={tr("Última sincronização", "Last sync")}>{op.phase} · {shortTime(op.finishedAt)}</KV>}
      </section>
      {managed.length > 0 && (
        <section className="section">
          <div className="section-head"><h3>{tr("Recursos", "Resources")} ({managed.length})</h3></div>
          {managed.map((m) => {
            const ref = refOf(m.group, m.kind);
            const bad = ["Degraded", "Missing"].includes(m.health ?? "");
            return (
              <div key={`${m.group}/${m.kind}/${m.namespace}/${m.name}`} className="pod-row" title={m.message} onClick={() => ref && showDetail(ref, { metadata: { name: m.name, namespace: m.namespace || undefined, uid: "" } })}>
                <span className="name-cell">{m.kind}/{m.name}</span>
                {m.prune && <Badge tone="warn">{tr("a remover", "to prune")}</Badge>}
                {m.sync && m.sync !== "Synced" && <Badge tone="warn">{m.sync}</Badge>}
                {m.health && <Badge tone={bad ? "bad" : m.health === "Healthy" ? "ok" : "info"}>{m.health}</Badge>}
              </div>
            );
          })}
        </section>
      )}
    </>
  );
}
