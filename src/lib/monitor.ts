/**
 * Pod monitor: what is being watched, which pods that covers and when something
 * deserves a notification. Pure functions, so the rules can be tested without the app.
 */
import type { KObject, Usage } from "../api/types";
import { cpuCores, memBytes } from "./format";
import { podRestarts, podStatus, type Tone } from "./status";

export const WATCH_KINDS = ["Pod", "Deployment", "StatefulSet", "DaemonSet"] as const;
export type WatchKind = (typeof WATCH_KINDS)[number];

/** A pod, or a workload whose pods are all watched (survives rollouts). */
export interface WatchEntry {
  kind: WatchKind;
  namespace: string;
  name: string;
}

/** Saved in the settings as "Kind/namespace/name". */
export function entryKey(e: WatchEntry): string {
  return `${e.kind}/${e.namespace}/${e.name}`;
}

export function parseEntry(key: string): WatchEntry | null {
  const [kind, namespace, name, ...rest] = key.split("/");
  if (rest.length || !namespace || !name || !(WATCH_KINDS as readonly string[]).includes(kind)) return null;
  return { kind: kind as WatchKind, namespace, name };
}

export function entriesOf(keys: string[] | undefined): WatchEntry[] {
  return (keys ?? []).map(parseEntry).filter((e): e is WatchEntry => !!e);
}

/** Whether the pod is the watched one, or belongs to the watched workload. */
export function podMatches(pod: KObject, e: WatchEntry): boolean {
  if ((pod.metadata.namespace ?? "") !== e.namespace) return false;
  if (e.kind === "Pod") return pod.metadata.name === e.name;
  const owners = pod.metadata.ownerReferences ?? [];
  if (e.kind === "Deployment") {
    // Pod → ReplicaSet "<deployment>-<pod-template-hash>" → Deployment.
    const hash = pod.metadata.labels?.["pod-template-hash"];
    return !!hash && owners.some((o) => o.kind === "ReplicaSet" && o.name === `${e.name}-${hash}`);
  }
  return owners.some((o) => o.kind === e.kind && o.name === e.name);
}

export function watchedPods(pods: KObject[], entries: WatchEntry[]): KObject[] {
  return pods.filter((p) => entries.some((e) => podMatches(p, e)));
}

/**
 * Statuses that don't stop a monitor that is already running: the cluster is being
 * checked again (opening it from the hotbar, the reconnect button, the health check) or
 * didn't answer once. The watches retry by themselves, so the history and the alerts go on.
 */
const KEEPS_RUNNING = new Set(["connected", "connecting", "offline"]);

/**
 * The clusters whose pod monitor runs: every connected cluster with something watched,
 * plus the ones already running that are only being checked again. A cluster that was
 * never connected, or needs a new login, doesn't start one.
 */
export function monitoredClusters(statuses: Record<string, { status: string }>, watched: Record<string, string[]>, running: ReadonlySet<string>): string[] {
  return Object.keys(statuses)
    .filter((id) => watched[id]?.length)
    .filter((id) => statuses[id].status === "connected" || (running.has(id) && KEEPS_RUNNING.has(statuses[id].status)))
    .sort();
}

export function podKey(p: KObject): string {
  return `${p.metadata.namespace ?? ""}/${p.metadata.name}`;
}

/** Sum of the containers' requests and limits. 0 means not set. */
export function podResources(p: KObject): { cpuRequest: number; cpuLimit: number; memRequest: number; memLimit: number } {
  const r = { cpuRequest: 0, cpuLimit: 0, memRequest: 0, memLimit: 0 };
  for (const c of p.spec?.containers ?? []) {
    r.cpuRequest += cpuCores(c.resources?.requests?.cpu);
    r.cpuLimit += cpuCores(c.resources?.limits?.cpu);
    r.memRequest += memBytes(c.resources?.requests?.memory);
    r.memLimit += memBytes(c.resources?.limits?.memory);
  }
  // A limit only counts when every container has one; otherwise the pod can grow past it.
  const all = (f: (c: any) => unknown) => (p.spec?.containers ?? []).every(f);
  if (!all((c) => c.resources?.limits?.cpu)) r.cpuLimit = 0;
  if (!all((c) => c.resources?.limits?.memory)) r.memLimit = 0;
  return r;
}

/** Why the last container that stopped stopped (OOMKilled, Error...). */
export function lastTermination(p: KObject): string | null {
  let best: { at: number; reason: string } | null = null;
  for (const c of p.status?.containerStatuses ?? []) {
    const t = c.lastState?.terminated;
    if (!t) continue;
    const at = new Date(t.finishedAt ?? 0).getTime();
    const reason = t.reason ?? (t.exitCode != null ? `exit ${t.exitCode}` : "Terminated");
    if (!best || at > best.at) best = { at, reason };
  }
  return best?.reason ?? null;
}

export interface PodSnap {
  key: string;
  name: string;
  namespace: string;
  status: string;
  tone: Tone;
  restarts: number;
  ready: boolean;
  lastReason: string | null;
  memPct: number | null;
}

export function snapshot(p: KObject, usage?: Usage): PodSnap {
  const st = podStatus(p);
  const cs = p.status?.containerStatuses ?? [];
  const { memLimit } = podResources(p);
  return {
    key: podKey(p),
    name: p.metadata.name,
    namespace: p.metadata.namespace ?? "",
    status: st.text,
    tone: st.tone,
    restarts: podRestarts(p),
    ready: cs.length > 0 && cs.every((c: any) => c.ready),
    lastReason: lastTermination(p),
    memPct: usage && memLimit ? usage.memory / memLimit : null,
  };
}

export type AlertTone = "bad" | "warn" | "ok";

export type AlertWhat = "broken" | "restarted" | "not_ready" | "memory" | "recovered" | "event";

export interface PodAlert {
  tone: AlertTone;
  what: AlertWhat;
  pod: string;
  namespace: string;
  /** Pod status (broken), reason of the last stop (broken, restarted) or event reason. */
  status?: string;
  reason?: string | null;
  /** Restarts since the last look, or memory as a percentage of the limit. */
  count?: number;
  message?: string;
}

/** The alert in both languages: the interface picks one, the terminal tools always use English. */
export function alertText(a: PodAlert): { pt: string; en: string } {
  switch (a.what) {
    case "broken": {
      const why = a.reason && a.reason !== a.status ? ` (${a.reason})` : "";
      return { pt: `${a.status}${why}`, en: `${a.status}${why}` };
    }
    case "restarted": {
      const why = a.reason ? `: ${a.reason}` : "";
      const n = a.count ?? 1;
      return { pt: `${n === 1 ? "reiniciou" : `reiniciou ${n} vezes`}${why}`, en: `${n === 1 ? "restarted" : `restarted ${n} times`}${why}` };
    }
    case "not_ready":
      return { pt: "deixou de ficar pronto", en: "is no longer ready" };
    case "memory":
      return { pt: `memória em ${a.count}% do limite`, en: `memory at ${a.count}% of the limit` };
    case "recovered":
      return { pt: "voltou a funcionar normalmente", en: "is running normally again" };
    case "event":
      return { pt: `${a.status}: ${a.message ?? ""}`.trim(), en: `${a.status}: ${a.message ?? ""}`.trim() };
  }
}

/** Memory above this share of the limit gets a warning; it is reset below RESET. */
export const MEMORY_WARN = 0.9;
const MEMORY_RESET = 0.8;

/**
 * What changed for the worse (or got better) between two looks at the same pod.
 * At most one alert per pod per look, the most serious one. `prev` missing means the
 * pod just appeared, which only matters when it already arrives broken.
 */
export function podAlert(prev: PodSnap | undefined, next: PodSnap): PodAlert | null {
  const base = { pod: next.name, namespace: next.namespace };
  const wasBad = prev?.tone === "bad";
  if (next.tone === "bad" && !wasBad) return { ...base, tone: "bad", what: "broken", status: next.status, reason: next.lastReason };
  if (!prev) return null;
  if (next.restarts > prev.restarts) return { ...base, tone: "warn", what: "restarted", count: next.restarts - prev.restarts, reason: next.lastReason };
  if (prev.ready && !next.ready && next.status === "Running") return { ...base, tone: "warn", what: "not_ready" };
  // Only when it crosses the line: a pod already high when it was first measured doesn't count.
  if (next.memPct != null && next.memPct >= MEMORY_WARN && prev.memPct != null && prev.memPct < MEMORY_WARN) {
    return { ...base, tone: "warn", what: "memory", count: Math.round(next.memPct * 100) };
  }
  if (wasBad && next.tone === "ok") return { ...base, tone: "ok", what: "recovered" };
  return null;
}

/** Keeps the memory warning from firing again while it stays high. */
export function settle(prev: PodSnap | undefined, next: PodSnap): PodSnap {
  if (prev?.memPct != null && prev.memPct >= MEMORY_WARN && next.memPct != null && next.memPct >= MEMORY_RESET) {
    return { ...next, memPct: Math.max(next.memPct, MEMORY_WARN) };
  }
  return next;
}

/** Compares two looks at all the watched pods. */
export function diffPods(prev: Map<string, PodSnap>, next: PodSnap[]): { alerts: PodAlert[]; snaps: Map<string, PodSnap> } {
  const alerts: PodAlert[] = [];
  const snaps = new Map<string, PodSnap>();
  for (const s of next) {
    const before = prev.get(s.key);
    const a = podAlert(before, s);
    if (a) alerts.push(a);
    snaps.set(s.key, settle(before, s));
  }
  return { alerts, snaps };
}

/** When the event last happened, whatever API version wrote it. */
export function eventTime(e: KObject): number {
  return new Date(e.lastTimestamp ?? e.series?.lastObservedTime ?? e.eventTime ?? e.metadata.creationTimestamp ?? 0).getTime();
}

/** Identifies one occurrence: the same event object counts again when it repeats. */
export function eventKey(e: KObject): string {
  return `${e.metadata.uid}:${e.count ?? e.series?.count ?? 1}`;
}

/** The same warning about the same pod (a BackOff that repeats) is told once in this window. */
export const QUIET_MS = 10 * 60_000;

/**
 * Warning events about watched pods that happened after `since` and weren't seen yet.
 * `seen` and `recent` are kept by the caller between calls.
 */
export function eventAlerts(events: KObject[], pods: Set<string>, since: number, seen: Set<string>, recent: Map<string, number>): PodAlert[] {
  const out: PodAlert[] = [];
  const sorted = [...events].sort((a, b) => eventTime(a) - eventTime(b));
  for (const e of sorted) {
    if (e.type !== "Warning" || e.involvedObject?.kind !== "Pod") continue;
    const namespace = e.involvedObject.namespace ?? e.metadata.namespace ?? "";
    const pod = e.involvedObject.name;
    const at = eventTime(e);
    if (!pods.has(`${namespace}/${pod}`) || at < since) continue;
    const k = eventKey(e);
    if (seen.has(k)) continue;
    seen.add(k);
    const topic = `${namespace}/${pod}|${e.reason}`;
    const last = recent.get(topic);
    if (last != null && at - last < QUIET_MS) continue;
    recent.set(topic, at);
    out.push({ tone: "warn", what: "event", pod, namespace, status: e.reason, message: e.message });
  }
  return out;
}
