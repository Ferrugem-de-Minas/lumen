import { tr } from "../lib/i18n";
import { newId, openDockTab } from "../state/store";
import type { ContextInfo, KObject, ResourceRef, WorkloadRef } from "../api/types";

export function openPodShell(ctx: string, pod: KObject, container?: string) {
  const c = container ?? pod.spec?.containers?.[0]?.name;
  openDockTab({
    id: newId(),
    kind: "terminal",
    title: `${pod.metadata.name}${c && (pod.spec?.containers?.length ?? 0) > 1 ? ` · ${c}` : ""}`,
    ctx,
    mode: "pod",
    target: { namespace: pod.metadata.namespace, pod: pod.metadata.name, container: c },
  });
}

export function openNodeShell(ctx: string, node: string) {
  openDockTab({ id: newId(), kind: "terminal", title: tr(`nó ${node}`, `node ${node}`), ctx, mode: "node", target: { node } });
}

export function openLocalTerminal(ctx: ContextInfo | null) {
  openDockTab({ id: newId(), kind: "terminal", title: ctx ? `local · ${ctx.alias || ctx.name}` : "local", ctx: ctx?.id ?? null, mode: "local", target: {} });
}

export function openLogs(ctx: string, pod: KObject, container?: string) {
  const containers = [...(pod.spec?.initContainers ?? []), ...(pod.spec?.containers ?? [])].map((c: any) => c.name);
  const c = container ?? pod.spec?.containers?.[0]?.name ?? containers[0];
  openDockTab({ id: newId(), kind: "logs", title: `logs · ${pod.metadata.name}`, ctx, namespace: pod.metadata.namespace!, pod: pod.metadata.name, containers, container: c });
}

export function openEditor(ctx: string, ref: ResourceRef, o: KObject) {
  openDockTab({ id: newId(), kind: "edit", title: tr(`editar · ${o.metadata.name}`, `edit · ${o.metadata.name}`), ctx, ref, namespace: o.metadata.namespace, name: o.metadata.name });
}

export function openCreate(ctx: string, initial?: string) {
  openDockTab({ id: newId(), kind: "create", title: tr("novo recurso", "new resource"), ctx, initial });
}

const names = (pod: any): string[] => [...(pod?.initContainers ?? []), ...(pod?.containers ?? [])].map((c: any) => c.name);

/** Kinds whose pods can be read together. */
export const LOG_KINDS = ["Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Job"];

export function openWorkloadLogs(ctx: string, w: WorkloadRef, containers: string[] = []) {
  openDockTab({ id: newId(), kind: "logs", title: `logs · ${w.name}`, ctx, namespace: w.namespace, pod: "", containers, container: "", workload: w });
}

export function openWorkloadLogsOf(ctx: string, kind: string, o: KObject) {
  openWorkloadLogs(ctx, { namespace: o.metadata.namespace!, kind, name: o.metadata.name }, names(o.spec?.template?.spec));
}

export function openFiles(ctx: string, pod: KObject, container?: string) {
  const containers: string[] = (pod.spec?.containers ?? []).map((c: any) => c.name);
  openDockTab({ id: newId(), kind: "files", title: tr(`arquivos · ${pod.metadata.name}`, `files · ${pod.metadata.name}`), ctx, namespace: pod.metadata.namespace!, pod: pod.metadata.name, containers, container: container ?? containers[0] });
}
