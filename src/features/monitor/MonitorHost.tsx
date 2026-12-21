import { useEffect, useMemo, useRef } from "react";
import { api } from "../../api";
import { useStore } from "../../state/store";
import { usePoll, useWatch } from "../../services/useWatch";
import { dropUsage, pushAlerts, recordUsage, setMonitorNs } from "../../services/monitor";
import { diffPods, entriesOf, eventAlerts, monitoredClusters, podKey, snapshot, watchedPods, type PodSnap, type WatchEntry } from "../../lib/monitor";
import { RESOURCES } from "../resources/catalog";

/**
 * Keeps an eye on the watched pods of every connected cluster, on any page of the app,
 * and raises the alerts. The pod monitor page only shows what this collects.
 */
export function MonitorHost() {
  const watched = useStore((s) => s.settings?.watchedPods ?? {});
  const statuses = useStore((s) => s.statuses);
  // Opening a cluster again marks it as "connecting" for a moment; the monitor of each
  // cluster keeps running through that, instead of starting over and losing its history.
  const running = useRef<ReadonlySet<string>>(new Set());
  const ids = monitoredClusters(statuses, watched, running.current);
  running.current = new Set(ids);
  return (
    <>
      {ids.map((ctx) => (
        <ClusterMonitor key={ctx} ctx={ctx} keys={watched[ctx]} />
      ))}
    </>
  );
}

function ClusterMonitor({ ctx, keys }: { ctx: string; keys: string[] }) {
  const sig = keys.join("|");
  const byNs = useMemo(() => {
    const m = new Map<string, WatchEntry[]>();
    for (const e of entriesOf(keys)) m.set(e.namespace, [...(m.get(e.namespace) ?? []), e]);
    return [...m.entries()];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);
  return (
    <>
      {byNs.map(([ns, entries]) => (
        <NsMonitor key={ns} ctx={ctx} ns={ns} entries={entries} />
      ))}
    </>
  );
}

/** One namespace at a time, so it works when the user can only list pods in some namespaces. */
function NsMonitor({ ctx, ns, entries }: { ctx: string; ns: string; entries: WatchEntry[] }) {
  const pods = useWatch(ctx, RESOURCES.pods.ref, [ns]);
  const events = useWatch(ctx, RESOURCES.events.ref, [ns]);
  const metrics = usePoll(() => api.podMetrics(ctx, ns), 15000, [ctx, ns]);
  const sig = entries.map((e) => `${e.kind}/${e.name}`).join("|");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const mine = useMemo(() => watchedPods(pods.items, entries), [pods.items, sig]);

  const snaps = useRef<Map<string, PodSnap> | null>(null);
  const since = useRef(Date.now());
  const seen = useRef(new Set<string>());
  const recent = useRef(new Map<string, number>());

  useEffect(() => {
    setMonitorNs(ctx, ns, { pods: mine, usage: metrics.data, metricsError: metrics.error, loading: pods.loading, error: pods.error });
  }, [ctx, ns, mine, metrics.data, metrics.error, pods.loading, pods.error]);
  useEffect(() => () => {
    setMonitorNs(ctx, ns, null);
    dropUsage(ctx, ns);
  }, [ctx, ns]);

  // Each answer of metrics-server becomes a point in the charts. Only the new answer
  // counts: a pod coming or going doesn't add a point.
  const mineRef = useRef(mine);
  mineRef.current = mine;
  useEffect(() => {
    if (metrics.data) recordUsage(ctx, metrics.data, mineRef.current.map(podKey));
  }, [ctx, metrics.data]);

  // Pod states: the first look only records how things are; alerts are for what changes after.
  useEffect(() => {
    if (pods.loading) return;
    const next = mine.map((p) => snapshot(p, metrics.data?.[podKey(p)]));
    const r = diffPods(snaps.current ?? new Map(), next);
    if (snaps.current) pushAlerts(ctx, r.alerts);
    snaps.current = r.snaps;
  }, [ctx, mine, metrics.data, pods.loading]);

  // Warning events (failed probes, BackOff, FailedScheduling...) about the watched pods.
  useEffect(() => {
    if (events.loading || pods.loading) return;
    pushAlerts(ctx, eventAlerts(events.items, new Set(mine.map(podKey)), since.current, seen.current, recent.current));
  }, [ctx, events.items, events.loading, mine, pods.loading]);

  return null;
}
