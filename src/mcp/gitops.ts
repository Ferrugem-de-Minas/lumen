/** Argo CD, Flux and costs. */
import { api } from "../api";
import { checkPrices, costs, DEFAULT_PRICES, money } from "../lib/cost";
import { bytes, cores } from "../lib/format";
import { canPause, gitopsRefs, gitopsSource, gitopsState, isArgo, isGitops } from "../lib/gitops";
import { tr } from "../lib/i18n";
import { loadCosts } from "../services/costs";
import { setPaused, syncNow, toPrune } from "../services/gitops";
import { saveSettings } from "../services/clusters";
import { contextLabel, getState } from "../state/store";
import { hideText, restore, type Args, type Handler } from "./bridge";
import { clusterOf, kinds, refOf } from "./cluster";

async function target(a: Args) {
  const c = clusterOf(a.cluster);
  const ref = await refOf(c.id, a.kind);
  if (!isGitops(ref)) throw new Error(`${ref.kind} is not of Argo CD or Flux; see list_gitops`);
  return { c, ref, o: await api.get(c.id, ref, a.namespace, a.name), where: `Cluster: ${contextLabel(c)} · namespace ${a.namespace}` };
}

export const gitopsTools: Record<string, Handler> = {
  list_gitops: async (a) => {
    const c = clusterOf(a.cluster);
    const refs = gitopsRefs(await kinds(c.id));
    if (!refs.length) return "This cluster has neither Argo CD nor Flux.";
    const lines = await Promise.all(refs.map(async (ref) => {
      const list = await api.list(c.id, ref, a.namespace).catch((e) => String(e?.message ?? e));
      if (typeof list === "string") return [`${ref.kind}: ${list}`];
      return list.map((o) => ({ o, st: gitopsState(ref, o) })).filter(({ st }) => !a.only_problems || st.tone === "bad" || st.tone === "warn").map(({ o, st }) =>
        `${ref.kind} ${o.metadata.namespace}/${o.metadata.name} ${[st.text, st.sync, isArgo(ref) && st.paused && "manual sync", st.revision, `from ${gitopsSource(ref, o)}`, st.tone !== "ok" && st.message].filter(Boolean).join("; ")}`);
    }));
    return hideText(lines.flat().join("\n")) || (a.only_problems ? "Nothing with a problem." : "Nothing found.");
  },

  sync_gitops: async (a, call) => {
    const { c, ref, o, where } = await target(a);
    const gone = toPrune(ref, o);
    if (a.prune && !isArgo(ref)) throw new Error('"prune" is only for Argo CD; Flux follows spec.prune');
    await call.confirm(tr(`Sincronizar ${ref.kind} "${a.name}"?`, `Sync ${ref.kind} "${a.name}"?`), [
      where,
      hideText(gitopsSource(ref, o)),
      ...(a.prune ? [tr("Exclui do cluster o que não está mais na origem:", "Deletes from the cluster what is no longer in the source:"), ...gone.map((m) => `${m.kind} ${m.namespace}/${m.name}`), ...(gone.length ? [] : [tr("nada, por enquanto", "nothing, for now")])] : []),
    ], tr("Sincronizar", "Sync"));
    await syncNow(c.id, ref, a.namespace, a.name, !!a.prune);
    call.done(tr(`Sincronização de "${a.name}" pedida`, `Sync of "${a.name}" requested`));
    return `sync requested; use list_gitops to follow${!a.prune && gone.length ? `. ${gone.length} resource(s) are no longer in the source and stay in the cluster without "prune"` : ""}`;
  },

  pause_gitops: async (a, call) => {
    const { c, ref, o, where } = await target(a);
    if (!canPause(ref, o)) throw new Error("this app has no automatic sync");
    if (gitopsState(ref, o).paused === a.pause) return a.pause ? "it is already paused" : "it is not paused";
    await call.confirm(a.pause ? tr(`Parar a sincronização automática de "${a.name}"?`, `Stop the automatic sync of "${a.name}"?`) : tr(`Retomar a sincronização automática de "${a.name}"?`, `Resume the automatic sync of "${a.name}"?`), [where], a.pause ? tr("Parar", "Stop") : tr("Retomar", "Resume"));
    await setPaused(c.id, ref, a.namespace, a.name, a.pause);
    call.done(a.pause ? tr(`"${a.name}" parado`, `"${a.name}" stopped`) : tr(`"${a.name}" retomado`, `"${a.name}" resumed`),
      restore(async () => gitopsState(ref, await api.get(c.id, ref, a.namespace, a.name)).paused, a.pause, () => setPaused(c.id, ref, a.namespace, a.name, !a.pause)));
    return a.pause ? "paused" : "resumed";
  },

  view_costs: async (a) => {
    const c = clusterOf(a.cluster);
    const saved = getState().settings?.contextPrices[c.id];
    const prices = saved ?? DEFAULT_PRICES;
    const input = await loadCosts(c.id, a.namespace ?? null);
    const all = costs(input, prices, a.by ?? "namespace");
    const rows = all.rows.filter((r) => !a.namespace || r.namespace === a.namespace);
    const show = (v: number) => money(v, prices.currency);
    const limit = a.limit ?? 50;
    return [
      `Estimate per month with what runs now. Prices${saved ? "" : " (examples: Google Cloud on demand in us-central1, set the real ones with set_cost_prices)"}: core ${prices.cpu}, GiB of memory ${prices.memory}, GiB of disk ${prices.storage} ${prices.currency}`,
      all.nodes == null ? "Nodes: no permission to see them" : `Nodes: ${show(all.nodes)}, of which ${show(all.idle!)} nobody reserved or uses`,
      `Whole ${input.nodes ? "cluster" : "visible part"}: ${show(all.total)} reserved or in use${all.waste == null ? "" : `, ${show(all.waste)} reserved and not used now`}`,
      ...(input.usage ? [] : ["There is no metrics-server, so only reservations count."]),
      ...rows.slice(0, limit).map((r) => `${r.kind} ${r.kind === "Namespace" ? "" : `${r.namespace}/`}${r.name}: ${show(r.cost)}${r.waste ? `, not used now ${show(r.waste)}` : ""}${r.pods ? `; ${r.pods} pod(s), cpu ${r.used ? `${cores(r.used.cpu)} used of ` : ""}${cores(r.cpu)} reserved, memory ${r.used ? `${bytes(r.used.memory, 0)} used of ` : ""}${bytes(r.memory, 0)} reserved` : ""}${r.storage ? `; disk ${bytes(r.storage, 0)}` : ""}`),
      ...(rows.length > limit ? [`… ${rows.length - limit} more`] : []),
    ].join("\n");
  },

  set_cost_prices: async (a, call) => {
    const c = clusterOf(a.cluster);
    const before = getState().settings?.contextPrices[c.id];
    const given = [a.currency, a.core, a.memory_gib, a.disk_gib];
    if (a.reset ? given.some((v) => v !== undefined) : given.every((v) => v === undefined)) throw new Error('use "reset" alone, or at least one price');
    const now = before ?? DEFAULT_PRICES;
    // The other prices would be in the old currency.
    if (a.currency !== undefined && a.currency.trim().toUpperCase() !== now.currency && given.some((v) => v === undefined)) throw new Error("to change the currency, give the three prices too");
    const next = a.reset ? undefined : checkPrices({ currency: a.currency ?? now.currency, cpu: a.core ?? now.cpu, memory: a.memory_gib ?? now.memory, storage: a.disk_gib ?? now.storage });
    const put = (p: typeof before) => saveSettings((s) => {
      if (p) s.contextPrices[c.id] = p;
      else delete s.contextPrices[c.id];
    });
    await put(next);
    const text = (p: typeof before) => JSON.stringify(p ?? null);
    call.done(tr(`Preços de "${contextLabel(c)}" ajustados`, `Prices of "${contextLabel(c)}" changed`), restore(async () => text(getState().settings?.contextPrices[c.id]), text(next), () => put(before)));
    return next ? `saved: core ${next.cpu}, GiB of memory ${next.memory}, GiB of disk ${next.storage} ${next.currency} per month` : "back to the example prices";
  },
};
