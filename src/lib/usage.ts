/**
 * CPU and memory history of the watched pods, for the charts of the pod monitor.
 * Pure functions, so they can be tested without the app.
 */
import type { Usage } from "../api/types";

/** One look at the usage of a pod: when (ms), cores and bytes. */
export interface UsageSample {
  t: number;
  cpu: number;
  memory: number;
}

/** History of each pod, by "namespace/name". */
export type UsageHistory = Record<string, UsageSample[]>;

/** How far back the history goes. */
export const HISTORY_MS = 60 * 60_000;

export const RANGES = [
  { id: "5m", ms: 5 * 60_000 },
  { id: "15m", ms: 15 * 60_000 },
  { id: "30m", ms: 30 * 60_000 },
  { id: "1h", ms: 60 * 60_000 },
] as const;
export type RangeId = (typeof RANGES)[number]["id"];

/**
 * Adds one look at the pods in `keys` and drops what is older than `keep`.
 * Pods without usage in this look keep their history (metrics-server may skip one round);
 * pods left with nothing go away. Returns the same object when nothing changed.
 */
export function addSamples(hist: UsageHistory, usage: Record<string, Usage> | null | undefined, keys: string[], at: number, keep = HISTORY_MS): UsageHistory {
  const from = at - keep;
  const out: UsageHistory = {};
  let changed = false;
  for (const [k, list] of Object.entries(hist)) {
    const kept = list[0]?.t >= from ? list : list.filter((s) => s.t >= from);
    if (kept !== list) changed = true;
    if (kept.length) out[k] = kept;
  }
  for (const k of keys) {
    const u = usage?.[k];
    if (!u) continue;
    const list = out[k] ?? [];
    const last = list[list.length - 1];
    // Time must move forward, or the line would go back on itself.
    if (last && last.t >= at) continue;
    out[k] = [...list, { t: at, cpu: u.cpu, memory: u.memory }];
    changed = true;
  }
  return changed ? out : hist;
}

/** Removes the pods whose key starts with `prefix` (a namespace that left the monitor). */
export function dropPrefix(hist: UsageHistory, prefix: string): UsageHistory {
  const keys = Object.keys(hist).filter((k) => k.startsWith(prefix));
  if (!keys.length) return hist;
  const out = { ...hist };
  for (const k of keys) delete out[k];
  return out;
}

/** The samples inside [from, to], plus the one just before, so the line starts at the edge. */
export function inWindow(list: UsageSample[], from: number, to = Infinity): UsageSample[] {
  let i = 0;
  while (i < list.length && list[i].t < from) i++;
  const start = Math.max(0, i - 1);
  let j = i;
  while (j < list.length && list[j].t <= to) j++;
  return list.slice(start, j);
}

/** Index of the sample closest in time to `t`, or -1 for an empty list. */
export function nearest(ts: number[], t: number): number {
  if (!ts.length) return -1;
  let lo = 0;
  let hi = ts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ts[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && Math.abs(ts[lo - 1] - t) <= Math.abs(ts[lo] - t) ? lo - 1 : lo;
}

/** The value of a pod at `t`, when it has a sample close enough. */
export function valueAt(list: UsageSample[], t: number, field: "cpu" | "memory", tolerance: number): number | null {
  const i = nearest(list.map((s) => s.t), t);
  if (i < 0 || Math.abs(list[i].t - t) > tolerance) return null;
  return list[i][field];
}

/**
 * Adds several pods into one line. Looks closer than `join` apart count as the same
 * moment (each namespace is asked on its own, a little apart from the others).
 */
export function sumSamples(lists: UsageSample[][], join = 5_000, tolerance = 10_000): UsageSample[] {
  const ts = [...new Set(lists.flatMap((l) => l.map((s) => s.t)))].sort((a, b) => a - b);
  const moments: number[] = [];
  for (const t of ts) if (!moments.length || t - moments[moments.length - 1] > join) moments.push(t);
  return moments.map((t) => {
    let cpu = 0;
    let memory = 0;
    for (const l of lists) {
      cpu += valueAt(l, t, "cpu", tolerance) ?? 0;
      memory += valueAt(l, t, "memory", tolerance) ?? 0;
    }
    return { t, cpu, memory };
  });
}

/** Lowest, average, highest and last value in a window. */
export function summary(list: UsageSample[], field: "cpu" | "memory"): { min: number; avg: number; max: number; last: number } | null {
  if (!list.length) return null;
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (const s of list) {
    const v = s[field];
    min = Math.min(min, v);
    max = Math.max(max, v);
    sum += v;
  }
  return { min, avg: sum / list.length, max, last: list[list.length - 1][field] };
}

/** A round top for the axis and its ticks (1, 2, 2.5 or 5 times a power of `base`). */
export function niceScale(max: number, ticks = 4, base: 10 | 1024 = 10): { top: number; step: number } {
  if (!(max > 0)) return { top: 1, step: 0.25 };
  const raw = max / ticks;
  const pow = base ** Math.floor(Math.log(raw) / Math.log(base));
  const steps = base === 1024 ? [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024] : [1, 2, 2.5, 5, 10];
  const step = pow * (steps.find((m) => pow * m >= raw) ?? steps[steps.length - 1]);
  return { top: Math.ceil(max / step) * step, step };
}

/** Times for the x axis, on round minutes, about `count` of them. */
export function timeTicks(from: number, to: number, count = 5): number[] {
  const span = to - from;
  if (span <= 0) return [];
  const opts = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880].map((m) => m * 60_000);
  const step = opts.find((s) => span / s <= count) ?? opts[opts.length - 1];
  const out: number[] = [];
  // Ticks of hours and days fall on the local clock, not on UTC.
  const zone = step > 3_600_000 ? new Date(from).getTimezoneOffset() * 60_000 : 0;
  for (let t = Math.ceil((from - zone) / step) * step + zone; t <= to; t += step) out.push(t);
  return out;
}
