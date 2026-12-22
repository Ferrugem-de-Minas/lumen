import { isMainWindow } from "../lib/window";
import { tr } from "../lib/i18n";
import { alertText, entriesOf, entryKey, WATCH_KINDS, type PodAlert, type WatchEntry, type WatchKind } from "../lib/monitor";
import { contextLabel, getState, setState, toast, type MonitorAlert, type MonitorNs } from "../state/store";
import { addSamples, dropPrefix } from "../lib/usage";
import type { KObject, Usage } from "../api/types";
import { saveSettings } from "./clusters";

/** The page of the pod monitor. */
export const MONITOR_VIEW = "pod-monitor";
const MAX_ALERTS = 300;
/** Above this many alerts at once, a single toast sums them up. */
const MAX_TOASTS = 3;

export function watchedEntries(ctx: string): WatchEntry[] {
  return entriesOf(getState().settings?.watchedPods?.[ctx]);
}

export function entryFor(kind: string, o: KObject): WatchEntry | null {
  if (!(WATCH_KINDS as readonly string[]).includes(kind) || !o.metadata.namespace) return null;
  return { kind: kind as WatchKind, namespace: o.metadata.namespace, name: o.metadata.name };
}

export function isWatched(ctx: string, e: WatchEntry): boolean {
  return (getState().settings?.watchedPods?.[ctx] ?? []).includes(entryKey(e));
}

/** Adds and removes items from the monitor of a cluster. Returns the keys that actually changed. */
export async function changeWatch(ctx: string, add: WatchEntry[], remove: WatchEntry[] = []): Promise<{ added: string[]; removed: string[] }> {
  const cur = getState().settings?.watchedPods?.[ctx] ?? [];
  const drop = new Set(remove.map(entryKey));
  const added = [...new Set(add.map(entryKey))].filter((k) => !cur.includes(k) && !drop.has(k));
  const removed = cur.filter((k) => drop.has(k));
  if (!added.length && !removed.length) return { added, removed };
  await saveSettings((s) => {
    s.watchedPods ??= {};
    const next = [...(s.watchedPods[ctx] ?? []).filter((k) => !drop.has(k)), ...added];
    if (next.length) s.watchedPods[ctx] = next;
    else delete s.watchedPods[ctx];
  });
  return { added, removed };
}

export async function toggleWatch(ctx: string, e: WatchEntry) {
  const on = isWatched(ctx, e);
  await changeWatch(ctx, on ? [] : [e], on ? [e] : []);
  toast("ok", on ? tr(`${e.name} saiu do monitor`, `${e.name} removed from the monitor`) : tr(`${e.name} está no monitor de pods`, `${e.name} is in the pod monitor`), on ? undefined : tr("Você será avisado quando aparecer um erro.", "You'll be told when an error shows up."));
}

export function setMonitorNs(ctx: string, ns: string, data: MonitorNs | null) {
  setState((s) => {
    const cur = { ...(s.monitor[ctx] ?? {}) };
    if (data) cur[ns] = data;
    else delete cur[ns];
    return { monitor: { ...s.monitor, [ctx]: cur } };
  });
}

/** Keeps one more look at the CPU and memory of the watched pods, for the charts. */
export function recordUsage(ctx: string, usage: Record<string, Usage> | null, keys: string[], at = Date.now()) {
  setState((s) => {
    const cur = s.usageHistory[ctx] ?? {};
    const next = addSamples(cur, usage, keys, at);
    return next === cur ? {} : { usageHistory: { ...s.usageHistory, [ctx]: next } };
  });
}

/** Forgets the history of a namespace that left the monitor. */
export function dropUsage(ctx: string, ns: string) {
  setState((s) => {
    const cur = s.usageHistory[ctx];
    const next = cur && dropPrefix(cur, `${ns}/`);
    return !cur || next === cur ? {} : { usageHistory: { ...s.usageHistory, [ctx]: next! } };
  });
}

let alertId = 1;

/** Records alerts and tells the user, wherever they are in the app. */
export function pushAlerts(ctx: string, alerts: PodAlert[]) {
  if (!alerts.length) return;
  const at = Date.now();
  const items: MonitorAlert[] = alerts.map((a) => ({ ...a, id: alertId++, at, ctx }));
  const st = getState();
  const looking = st.active === ctx && st.view === MONITOR_VIEW;
  const problems = items.filter((a) => a.tone !== "ok").length;
  setState((s) => ({
    alerts: [...[...items].reverse(), ...s.alerts].slice(0, MAX_ALERTS),
    unseenAlerts: looking || !problems ? s.unseenAlerts : { ...s.unseenAlerts, [ctx]: (s.unseenAlerts[ctx] ?? 0) + problems },
  }));
  // One notice per alert, not one per window.
  if (!isMainWindow()) return;
  const where = st.active === ctx ? "" : ` · ${contextLabel(st.contexts.find((c) => c.id === ctx))}`;
  if (items.length > MAX_TOASTS) {
    const bad = items.some((a) => a.tone === "bad");
    toast(bad ? "bad" : "warn", tr(`${items.length} alertas nos pods monitorados${where}`, `${items.length} alerts in the watched pods${where}`), [...new Set(items.map((a) => a.pod))].slice(0, 6).join(", "));
    return;
  }
  for (const a of items) {
    const t = alertText(a);
    toast(a.tone, `${a.pod}${where}`, tr(t.pt, t.en));
  }
}

export function markAlertsSeen(ctx: string) {
  setState((s) => (s.unseenAlerts[ctx] ? { unseenAlerts: { ...s.unseenAlerts, [ctx]: 0 } } : {}));
}

export function clearAlerts(ctx: string) {
  setState((s) => ({ alerts: s.alerts.filter((a) => a.ctx !== ctx), unseenAlerts: { ...s.unseenAlerts, [ctx]: 0 } }));
}
