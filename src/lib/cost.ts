/** What each namespace and workload costs, from what they reserve and use. Pure functions. */
import type { CostPrices, KObject, Usage } from "../api/types";
import { cpuCores, memBytes } from "./format";
import { locale } from "./i18n";

const GIB = 1024 ** 3;

/** On-demand prices of GCP in us-central1, the ones OpenCost starts with, in a month of 730 hours. */
export const DEFAULT_PRICES: CostPrices = { currency: "USD", cpu: 23.08, memory: 3.09, storage: 0.04 };

export interface CostRow {
  key: string;
  namespace: string;
  kind: string;
  name: string;
  pods: number;
  /** Cores and bytes reserved by the requests. */
  cpu: number;
  memory: number;
  /** Null without a metrics-server. */
  used: Usage | null;
  storage: number;
  /** Per month. */
  cost: number;
  /** Reserved and not used now, per month. Null when the usage is not known. */
  waste: number | null;
}

export interface Costs {
  rows: CostRow[];
  total: number;
  waste: number | null;
  /** Price of the nodes, and of the part of them that nobody reserved or uses. Null without permission to see the nodes. */
  nodes: number | null;
  idle: number | null;
}

export interface CostInput {
  pods: KObject[];
  nodes: KObject[] | null;
  usage: Record<string, Usage> | null;
  claims: KObject[] | null;
}

/** What the scheduler reserves for a pod. */
export function podRequests(p: KObject): Usage {
  const sp = p.spec ?? {};
  const of = (c: any, k: "cpu" | "memory") => (k === "cpu" ? cpuCores : memBytes)(c?.resources?.requests?.[k]);
  const total = (k: "cpu" | "memory") => {
    // Init containers run one at a time, next to the sidecars that started before them.
    let sidecars = 0;
    let peak = 0;
    for (const c of sp.initContainers ?? []) {
      if (c.restartPolicy === "Always") peak = Math.max(peak, (sidecars += of(c, k)));
      else peak = Math.max(peak, sidecars + of(c, k));
    }
    const running = (sp.containers ?? []).reduce((a: number, c: any) => a + of(c, k), 0) + sidecars;
    const whole = sp.resources?.requests?.[k] != null ? of(sp, k) : Math.max(running, peak);
    return whole + (k === "cpu" ? cpuCores : memBytes)(sp.overhead?.[k]);
  };
  return { cpu: total("cpu"), memory: total("memory") };
}

/** The Deployment and not its ReplicaSet, the CronJob and not each Job. */
export function workloadOf(p: KObject): { kind: string; name: string } {
  const own = p.metadata.ownerReferences?.find((o) => o.controller) ?? p.metadata.ownerReferences?.[0];
  if (!own) return { kind: "Pod", name: p.metadata.name };
  const hash = p.metadata.labels?.["pod-template-hash"];
  if (own.kind === "ReplicaSet" && hash && own.name.endsWith(`-${hash}`)) return { kind: "Deployment", name: own.name.slice(0, -hash.length - 1) };
  const cron = own.kind === "Job" && own.name.match(/^(.+)-\d{8,}$/);
  return cron ? { kind: "CronJob", name: cron[1] } : { kind: own.kind, name: own.name };
}

export function costs({ pods, nodes, usage, claims }: CostInput, prices: CostPrices, by: "namespace" | "workload"): Costs {
  const rows = new Map<string, CostRow>();
  const row = (namespace: string, kind: string, name: string) => {
    const [k, n] = by === "namespace" ? ["Namespace", namespace] : [kind, name];
    const key = `${k}/${namespace}/${n}`;
    let r = rows.get(key);
    if (!r) rows.set(key, (r = { key, namespace, kind: k, name: n, pods: 0, cpu: 0, memory: 0, used: usage && { cpu: 0, memory: 0 }, storage: 0, cost: 0, waste: usage && 0 }));
    return r;
  };
  const price = (u: Usage) => u.cpu * prices.cpu + (u.memory / GIB) * prices.memory;
  let compute = 0;
  const mounted = new Set<string>();
  for (const p of pods) {
    const ns = p.metadata.namespace ?? "";
    const over = ["Succeeded", "Failed"].includes(p.status?.phase);
    if (!over) for (const v of p.spec?.volumes ?? []) {
      if (v.persistentVolumeClaim) mounted.add(`${ns}/${v.persistentVolumeClaim.claimName}`);
      if (v.ephemeral) mounted.add(`${ns}/${p.metadata.name}-${v.name}`);
    }
    // Only a pod that has a node takes something from it.
    if (over || !p.spec?.nodeName) continue;
    const { kind, name } = workloadOf(p);
    const r = row(ns, kind, name);
    const req = podRequests(p);
    const used = usage?.[`${ns}/${p.metadata.name}`];
    // Whoever uses more than it reserved takes that from the node too.
    const cost = price({ cpu: Math.max(req.cpu, used?.cpu ?? 0), memory: Math.max(req.memory, used?.memory ?? 0) });
    r.pods++;
    r.cpu += req.cpu;
    r.memory += req.memory;
    r.cost += cost;
    compute += cost;
    // A pod that has just started has no usage yet: that is not waste.
    if (used && r.used) {
      r.used.cpu += used.cpu;
      r.used.memory += used.memory;
      r.waste! += price({ cpu: Math.max(0, req.cpu - used.cpu), memory: Math.max(0, req.memory - used.memory) });
    }
  }
  for (const c of claims ?? []) {
    if (c.status?.phase !== "Bound") continue;
    const ns = c.metadata.namespace ?? "";
    const r = row(ns, "PersistentVolumeClaim", c.metadata.name);
    const size = memBytes(c.status?.capacity?.storage ?? c.spec?.resources?.requests?.storage);
    const cost = (size / GIB) * prices.storage;
    r.storage += size;
    r.cost += cost;
    if (!mounted.has(`${ns}/${c.metadata.name}`)) r.waste = (r.waste ?? 0) + cost;
  }
  const list = [...rows.values()].sort((a, b) => b.cost - a.cost || a.key.localeCompare(b.key));
  const capacity = nodes && nodes.reduce((a, n) => a + price({ cpu: cpuCores(n.status?.capacity?.cpu), memory: memBytes(n.status?.capacity?.memory) }), 0);
  return {
    rows: list,
    total: list.reduce((a, r) => a + r.cost, 0),
    waste: list.some((r) => r.waste != null) ? list.reduce((a, r) => a + (r.waste ?? 0), 0) : null,
    nodes: capacity,
    idle: capacity == null ? null : Math.max(0, capacity - compute),
  };
}

export const money = (v: number, currency: string) => new Intl.NumberFormat(locale, { style: "currency", currency, maximumFractionDigits: v !== 0 && Math.abs(v) < 100 ? 2 : 0 }).format(v);

/** The prices, or why they can't be used. */
export function checkPrices(p: CostPrices): CostPrices {
  const currency = p.currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error(`"${p.currency}" ≠ USD, BRL, EUR…`);
  for (const k of ["cpu", "memory", "storage"] as const) if (!(p[k] >= 0 && p[k] < 1e9)) throw new Error(`${k}: ${p[k]}`);
  return { ...p, currency };
}
