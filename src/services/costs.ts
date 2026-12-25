import { api } from "../api";
import { RESOURCES } from "../features/resources/catalog";
import type { CostInput } from "../lib/cost";

/**
 * Everything the page needs. With permission for one namespace only, the costs are of that
 * namespace; without nodes or metrics-server, what depends on them stays out.
 */
export async function loadCosts(ctx: string, only: string | null): Promise<CostInput> {
  const optional = <T>(p: Promise<T>) => p.catch(() => null);
  const all = (r: "pods" | "pvc", ns: string | null) => api.list(ctx, RESOURCES[r].ref, ns);
  let ns: string | null = null;
  const pods = await all("pods", null).catch((e) => {
    if (!only) throw e;
    return all("pods", (ns = only));
  });
  const [nodes, usage, claims] = await Promise.all([ns ? null : optional(api.list(ctx, RESOURCES.nodes.ref)), optional(api.podMetrics(ctx, ns)), optional(all("pvc", ns))]);
  return { pods, nodes, usage: usage && Object.keys(usage).length ? usage : null, claims };
}
