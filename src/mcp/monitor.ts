/** Pod monitor from the terminal: choose what to watch and read the dashboard and its alerts. */
import { api } from "../api";
import { errMessage } from "../api/gateway";
import { tr } from "../lib/i18n";
import { bytes, cores } from "../lib/format";
import { alertText, entryKey, lastTermination, podKey, podResources, watchedPods, WATCH_KINDS, type WatchEntry, type WatchKind } from "../lib/monitor";
import { podReady, podRestarts, podStatus } from "../lib/status";
import { summary } from "../lib/usage";
import { changeWatch, watchedEntries } from "../services/monitor";
import { contextLabel, getState } from "../state/store";
import { RESOURCES } from "../features/resources/catalog";
import type { Args, Handler } from "./bridge";
import { clusterOf } from "./cluster";

const KIND: Record<string, WatchKind> = {
  pod: "Pod", pods: "Pod", po: "Pod",
  deployment: "Deployment", deployments: "Deployment", deploy: "Deployment",
  statefulset: "StatefulSet", statefulsets: "StatefulSet", sts: "StatefulSet",
  daemonset: "DaemonSet", daemonsets: "DaemonSet", ds: "DaemonSet",
};
const DEF_OF: Record<WatchKind, string> = { Pod: "pods", Deployment: "deployments", StatefulSet: "statefulsets", DaemonSet: "daemonsets" };

function entryOf(a: Args): WatchEntry {
  const kind = KIND[String(a.kind ?? "").trim().toLowerCase()];
  if (!kind) throw new Error(`"kind" must be one of ${WATCH_KINDS.join(", ")}`);
  if (!a.namespace || !a.name) throw new Error('each item needs "namespace" and "name"');
  return { kind, namespace: String(a.namespace), name: String(a.name) };
}

const usagePct = (used: number | undefined, max: number) => (used != null && max ? ` (${Math.round((used / max) * 100)}% of the limit)` : "");

export const monitorTools: Record<string, Handler> = {
  watch_pods: async (a, call) => {
    const c = clusterOf(a.cluster);
    const add: WatchEntry[] = (a.add ?? []).map(entryOf);
    const remove: WatchEntry[] = (a.remove ?? []).map(entryOf);
    if (!add.length && !remove.length) throw new Error('use "add" or "remove"');
    // Only what exists goes in, so a typo doesn't sit in the monitor watching nothing.
    for (const e of add) await api.get(c.id, RESOURCES[DEF_OF[e.kind]].ref, e.namespace, e.name);
    const r = await changeWatch(c.id, add, remove);
    if (r.added.length || r.removed.length) {
      const what = [...r.added.map((k) => `+${k}`), ...r.removed.map((k) => `-${k}`)].join(", ");
      call.done(tr(`Monitor de pods de "${contextLabel(c)}": ${what}`, `Pod monitor of "${contextLabel(c)}": ${what}`), async () => {
        const back = (keys: string[]) => keys.map((k) => [...add, ...remove].find((e) => entryKey(e) === k)!);
        await changeWatch(c.id, back(r.removed), back(r.added));
        return true;
      });
    }
    const now = watchedEntries(c.id).map(entryKey);
    return `${r.added.length} added, ${r.removed.length} removed. Watching: ${now.join(", ") || "nothing"}. The user is told in the app when these pods break, restart, stop being ready, get close to the memory limit or get warning events.`;
  },

  view_pod_monitor: async (a) => {
    const c = clusterOf(a.cluster);
    const entries = watchedEntries(c.id);
    if (!entries.length) return "The pod monitor of this cluster is empty. Use watch_pods to add pods or workloads.";
    const out: string[] = [`Watching: ${entries.map(entryKey).join(", ")}`];
    const minutes = Math.min(60, Math.max(1, Math.round(a.minutes ?? 15)));
    const history = getState().usageHistory[c.id] ?? {};
    const since = Date.now() - minutes * 60_000;
    for (const ns of [...new Set(entries.map((e) => e.namespace))]) {
      const mine = entries.filter((e) => e.namespace === ns);
      try {
        const [pods, usage] = await Promise.all([api.list(c.id, RESOURCES.pods.ref, ns), api.podMetrics(c.id, ns).catch(() => null)]);
        const list = watchedPods(pods, mine);
        if (!list.length) out.push(`${ns}: no pods right now`);
        for (const p of list) {
          const u = usage?.[podKey(p)];
          const r = podResources(p);
          const last = lastTermination(p);
          const metrics = u ? ` cpu ${cores(u.cpu)}${usagePct(u.cpu, r.cpuLimit)} memory ${bytes(u.memory)}${usagePct(u.memory, r.memLimit)}` : "";
          out.push(`${podKey(p)} ${podStatus(p).text} ready ${podReady(p)} restarts ${podRestarts(p)}${last ? ` last stop ${last}` : ""}${metrics}`);
          const recent = (history[podKey(p)] ?? []).filter((x) => x.t >= since);
          const cpu = summary(recent, "cpu");
          const mem = summary(recent, "memory");
          if (cpu && mem) out.push(`  last ${minutes} min (${recent.length} samples): cpu min ${cores(cpu.min)} avg ${cores(cpu.avg)} max ${cores(cpu.max)}, memory min ${bytes(mem.min)} avg ${bytes(mem.avg)} max ${bytes(mem.max)}`);
        }
        if (!usage) out.push(`${ns}: no CPU and memory usage (metrics-server didn't answer)`);
      } catch (e) {
        out.push(`${ns}: couldn't list pods: ${errMessage(e)}`);
      }
    }
    const alerts = getState().alerts.filter((x) => x.ctx === c.id).slice(0, a.alerts ?? 30);
    out.push(alerts.length ? "Recent alerts, newest first:" : "No alerts since the app opened.");
    for (const x of alerts) out.push(`${new Date(x.at).toISOString()} ${x.tone === "bad" ? "error" : x.tone === "warn" ? "warning" : "ok"} ${x.namespace}/${x.pod}: ${alertText(x).en}`);
    return out.join("\n");
  },
};
