/** Argo CD and Flux objects: how they are, what they manage and the patches that move them. Pure functions. */
import type { KObject, ResourceRef } from "../api/types";
import type { Tone } from "./status";

const FLUX = ["kustomize.toolkit.fluxcd.io", "helm.toolkit.fluxcd.io", "source.toolkit.fluxcd.io"];
/** In the order of the page. Sources come last, because they only feed the others. */
export const GITOPS_KINDS = [
  { kind: "Application", group: "argoproj.io" },
  { kind: "Kustomization", group: FLUX[0] },
  { kind: "HelmRelease", group: FLUX[1] },
  ...["GitRepository", "OCIRepository", "HelmRepository", "HelmChart", "Bucket"].map((kind) => ({ kind, group: FLUX[2] })),
];

export const isGitops = (r: ResourceRef) => GITOPS_KINDS.some((k) => k.kind === r.kind && k.group === r.group);
export const isArgo = (r: { group: string }) => r.group === "argoproj.io";

/** The kinds that this cluster has. */
export const gitopsRefs = <T extends ResourceRef>(all: T[]): T[] => GITOPS_KINDS.flatMap((k) => all.filter((r) => r.kind === k.kind && r.group === k.group).slice(0, 1));

export interface GitopsState {
  text: string;
  tone: Tone;
  /** Synced or OutOfSync; null for what has nothing to sync. */
  sync: string | null;
  revision: string;
  message: string;
  paused: boolean;
  busy: boolean;
}

/** "main@sha1:0123456789…" and "0123456789…" as people read them. */
export const shortRevision = (r?: string) => (r ?? "").replace(/\b[0-9a-f]{12,64}\b/g, (h) => h.slice(0, 8)).replace(/sha(1|256):/, "");

export function gitopsState(ref: { group: string }, o: KObject): GitopsState {
  return isArgo(ref) ? argoState(o) : fluxState(o);
}

function argoState(o: KObject): GitopsState {
  const s = o.status ?? {};
  const op = s.operationState;
  const health = s.health?.status ?? "Unknown";
  const sync = s.sync?.status ?? "Unknown";
  const busy = !!o.operation || op?.phase === "Running" || op?.phase === "Terminating";
  const broken = (s.conditions ?? []).find((c: any) => /Error$/.test(c.type));
  const failed = !busy && ["Failed", "Error"].includes(op?.phase);
  const auto = o.spec?.syncPolicy?.automated;
  const revisions: string[] = s.sync?.revisions ?? [s.sync?.revision];
  const tone: Tone = broken || failed || ["Degraded", "Missing"].includes(health) ? "bad" : busy || health === "Progressing" ? "info" : sync !== "Synced" || health === "Unknown" ? "warn" : health === "Suspended" ? "muted" : "ok";
  return {
    text: broken ? broken.type : failed ? `Sync ${op.phase}` : busy ? "Syncing" : health,
    tone,
    sync,
    revision: revisions.filter(Boolean).map(shortRevision).join(", "),
    message: broken?.message ?? (failed ? op.message : s.health?.message) ?? "",
    paused: !auto || auto.enabled === false,
    busy,
  };
}

function fluxState(o: KObject): GitopsState {
  const s = o.status ?? {};
  const cond = (t: string) => (s.conditions ?? []).find((c: any) => c.type === t);
  const ready = cond("Ready");
  const paused = !!o.spec?.suspend;
  const stale = o.metadata.generation != null && s.observedGeneration != null && s.observedGeneration < o.metadata.generation;
  const busy = !paused && (ready?.status === "Unknown" || cond("Reconciling")?.status === "True" || (!!ready && stale));
  const [applied, attempted] = [s.lastAppliedRevision, s.lastAttemptedRevision];
  const last = s.history?.[0];
  const revision = applied ?? s.artifact?.revision ?? (last?.chartVersion ? `${last.chartName}@${last.chartVersion}` : attempted);
  const [text, tone]: [string, Tone] = paused ? ["Suspended", "muted"] : ready?.status === "False" ? [ready.reason ?? "Failed", "bad"] : busy ? ["Reconciling", "info"] : ready?.status === "True" ? ["Ready", "ok"] : ["Unknown", "warn"];
  return { text, tone, sync: o.kind === "Kustomization" && attempted ? (applied === attempted ? "Synced" : "OutOfSync") : null, revision: shortRevision(revision), message: ready?.message ?? "", paused, busy };
}

/** Where it comes from, in one line. */
export function gitopsSource(ref: { group: string }, o: KObject): string {
  const sp = o.spec ?? {};
  if (isArgo(ref)) return (sp.sources ?? [sp.source]).filter(Boolean).map((s: any) => [s.repoURL, s.chart ?? s.path, s.targetRevision && `@${s.targetRevision}`].filter(Boolean).join(" ")).join(", ");
  if (sp.url) return `${sp.url}${sp.ref ? ` @${sp.ref.commit ?? sp.ref.tag ?? sp.ref.semver ?? sp.ref.digest ?? sp.ref.name ?? sp.ref.branch}` : ""}`;
  const from = sourceOf(o);
  return [from && `${from.kind}/${from.name}`, sp.path ?? sp.chart?.spec?.chart, sp.chart?.spec?.version && `@${sp.chart.spec.version}`].filter(Boolean).join(" ") || (sp.bucketName ?? "");
}

/** The Flux source that feeds a Kustomization or HelmRelease. */
export function sourceOf(o: KObject): { kind: string; name: string; namespace: string } | null {
  const r = o.spec?.sourceRef ?? o.spec?.chart?.spec?.sourceRef ?? o.spec?.chartRef;
  return r?.kind && r.name ? { kind: r.kind, name: r.name, namespace: r.namespace ?? o.metadata.namespace ?? "" } : null;
}

export interface Managed {
  group: string;
  kind: string;
  namespace: string;
  name: string;
  sync?: string;
  health?: string;
  message?: string;
  prune?: boolean;
}

/** What it created in the cluster, the problems first. */
export function managedBy(ref: { group: string }, o: KObject): Managed[] {
  if (isArgo(ref)) {
    const list: Managed[] = (o.status?.resources ?? []).map((r: any) => ({ group: r.group ?? "", kind: r.kind, namespace: r.namespace ?? "", name: r.name, sync: r.status, health: r.health?.status, message: r.health?.message, prune: r.requiresPruning }));
    const bad = (m: Managed) => (["Degraded", "Missing"].includes(m.health ?? "") ? 0 : m.sync && m.sync !== "Synced" ? 1 : 2);
    return list.sort((a, b) => bad(a) - bad(b));
  }
  return (o.status?.inventory?.entries ?? []).map(({ id }: { id: string }) => {
    // "namespace_name_group_Kind"; the ":" of RBAC names is written "__".
    const p = id.split("_");
    return { namespace: p[0], name: p.slice(1, -2).join("_").replace(/__/g, ":"), group: p[p.length - 2], kind: p[p.length - 1] };
  });
}

// ---------- patches (JSON merge patch) ----------

/** What the Argo CD server itself writes when someone presses Sync. */
export function argoSyncPatch(o: KObject, prune: boolean) {
  const p = o.spec?.syncPolicy ?? {};
  return {
    operation: {
      initiatedBy: { username: "lumen" },
      ...(p.retry && { retry: p.retry }),
      sync: { ...(prune && { prune: true }), ...(p.syncOptions?.length && { syncOptions: p.syncOptions }) },
    },
  };
}
export const fluxSyncPatch = (now = new Date()) => ({ metadata: { annotations: { "reconcile.fluxcd.io/requestedAt": now.toISOString() } } });
export const pausePatch = (ref: { group: string }, pause: boolean) => (isArgo(ref) ? { spec: { syncPolicy: { automated: { enabled: pause ? false : null } } } } : { spec: { suspend: pause } });

/** Argo CD without automatic sync has nothing to pause. */
export const canPause = (ref: { group: string }, o: KObject) => !isArgo(ref) || !!o.spec?.syncPolicy?.automated;
