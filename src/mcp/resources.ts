import { api } from "../api";
import { loadNamespaces } from "../services/clusters";
import { RESOURCES } from "../features/resources/catalog";
import { bytes, cores } from "../lib/format";
import { tr } from "../lib/i18n";
import { searchObjects } from "../lib/search";
import { contextLabel, getState, setState } from "../state/store";
import type { ContextInfo, KObject, ResourceRef } from "../api/types";
import { HIDDEN, restore, show, type Args, type Call, type Field, type Handler } from "./bridge";
import { applyPreview, deletedTogether } from "./preview";
import { clusterOf, diff, essence, eventLine, eventTime, hideSecret, hideYaml, isBad, kinds, line, place, refOf, replaceParts } from "./cluster";

const on = (c: ContextInfo, ns?: string | null) => `${contextLabel(c)}${ns ? ` · ${ns}` : ""}`;

/** Lê de novo na hora de mudar, para não passar por cima do que outra pessoa fez. */
const read = (c: ContextInfo, ref: ResourceRef, ns: string | null, name: string) => api.get(c.id, ref, ns, name);

/** Desfaz gravando o conteúdo de antes por cima da versão atual. */
const undoTo = (c: ContextInfo, ref: ResourceRef, ns: string | null, name: string, before: KObject, after: KObject) =>
  restore(
    async () => essence(await read(c, ref, ns, name)),
    essence(after),
    async () => {
      const now = await read(c, ref, ns, name);
      const { resourceVersion, ...metadata } = before.metadata;
      await api.replaceYaml(c.id, ref, ns, name, JSON.stringify({ ...before, metadata: { ...metadata, resourceVersion: now.metadata.resourceVersion } }));
    },
  );

/**
 * O cluster muda o status o tempo todo, e a pessoa leva um tempo para confirmar: se só isso
 * mudou, grava por cima da versão mais nova. Se mudou o que a pessoa controla, recusa.
 */
async function replace(c: ContextInfo, ref: ResourceRef, ns: string | null, name: string, before: KObject, yaml: string): Promise<KObject> {
  for (let tries = 0; ; tries++) {
    const now = await read(c, ref, ns, name);
    if (JSON.stringify(essence(now)) !== JSON.stringify(essence(before))) throw new Error("someone else changed this resource while the user was confirming; read it again and retry");
    // Com aspas simples, duplas ou nenhuma, conforme de onde veio o YAML.
    const version = new RegExp(`(resourceVersion"?: *)(["']?)${before.metadata.resourceVersion}\\2(?=[\\s,}]|$)`, "g");
    const next = yaml.replace(version, (_, key, quote) => `${key}${quote}${now.metadata.resourceVersion}${quote}`);
    try {
      return await api.replaceYaml(c.id, ref, ns, name, next);
    } catch (e) {
      const newer = (await read(c, ref, ns, name)).metadata.resourceVersion;
      if (tries >= 4 || newer === now.metadata.resourceVersion) throw e;
    }
  }
}

async function target(a: Args, allowed: string[]) {
  const c = clusterOf(a.cluster);
  const ref = await refOf(c.id, a.kind);
  if (!allowed.includes(ref.kind)) throw new Error(`this works with ${allowed.join(", ")}, not with ${ref.kind}`);
  return { c, ref };
}

async function setSecret(a: Args, call: Call) {
  const c = clusterOf(a.cluster);
  const ref = RESOURCES.secrets.ref;
  const before = await read(c, ref, a.namespace, a.name);
  const keys = [...new Set<string>(a.keys)];
  const fields: Field[] = keys.map((k) => ({ key: k, label: `${k}${before.data?.[k] === undefined ? tr(" (nova)", " (new)") : ""}`, secret: true }));
  const typed = await call.ask(tr(`Mudar o Secret "${a.name}"?`, `Change the Secret "${a.name}"?`), [on(c, a.namespace)], tr("Salvar", "Save"), fields);
  const encode = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));
  const data = { ...before.data, ...Object.fromEntries(keys.map((k) => [k, encode(typed[k])])) };
  const after = await api.replaceYaml(c.id, ref, a.namespace, a.name, JSON.stringify({ ...before, data }));
  call.done(tr(`Secret "${a.name}": ${keys.join(", ")}`, `Secret "${a.name}": ${keys.join(", ")}`), undoTo(c, ref, a.namespace, a.name, before, after));
  return `saved ${keys.join(", ")} in ${a.namespace}/${a.name}. Pods that read it as variables only see it after a restart`;
}

export const resourceTools: Record<string, Handler> = {
  cluster_overview: async (a) => show(await api.overview(clusterOf(a.cluster).id)),

  select_namespaces: async (a, call) => {
    const c = clusterOf(a.cluster);
    await loadNamespaces(c.id);
    const all = getState().namespaces[c.id] ?? [];
    const unknown = a.namespaces.find((n: string) => all.length && !all.includes(n));
    if (unknown) throw new Error(`namespace not found: "${unknown}". There is: ${all.join(", ")}`);
    const before = getState().selectedNs[c.id] ?? [];
    const set = (v: string[]) => setState((s) => ({ selectedNs: { ...s.selectedNs, [c.id]: v } }));
    set(a.namespaces);
    const text = a.namespaces.join(", ") || "all";
    call.done(`Namespaces: ${text}`, async () => (set(before), true));
    return `showing: ${text}`;
  },

  list_kinds: async (a) => {
    const q = (a.search ?? "").toLowerCase();
    const list = (await kinds(clusterOf(a.cluster).id)).filter((r) => `${r.kind} ${r.plural} ${r.group}`.toLowerCase().includes(q));
    return list.map((r) => `${r.kind} (${r.plural}${r.group ? `.${r.group}` : ""}) ${r.version}${r.namespaced ? "" : ", cluster-wide"}`).join("\n") || "No kinds found.";
  },

  list_resources: async (a) => {
    const c = clusterOf(a.cluster);
    const ref = await refOf(c.id, a.kind);
    let list = (await api.list(c.id, ref, ref.namespaced ? a.namespace : null, a.selector)).map((o) => ({ ...o, kind: ref.kind }));
    if (a.search) list = searchObjects(list, a.search, ref.kind);
    if (a.only_problems) list = list.filter(isBad);
    if (ref.kind === "Event") list.sort((x, y) => eventTime(y).localeCompare(eventTime(x)));
    const limit = a.limit ?? 200;
    const more = list.length - limit;
    return `${list.length} ${ref.plural}${a.namespace && ref.namespaced ? ` in ${a.namespace}` : ""}\n${list.slice(0, limit).map(ref.kind === "Event" ? eventLine : line).join("\n")}${more > 0 ? `\n… ${more} more` : ""}`;
  },

  view_resource: async (a) => {
    const c = clusterOf(a.cluster);
    const ref = await refOf(c.id, a.kind);
    const ns = place(ref, a.namespace);
    const o = await read(c, ref, ns, a.name);
    const text = ref.kind === "Secret" ? JSON.stringify(hideSecret(o), null, 2) : hideYaml(await api.yaml(c.id, ref, ns, a.name));
    if (!a.events) return text;
    const events = await api.events(c.id, ns, o.metadata.uid);
    return `${text}\n\nEvents:\n${events.map(eventLine).join("\n") || "none"}`;
  },

  list_events: async (a) => {
    const c = clusterOf(a.cluster);
    let list: KObject[];
    if (a.name) {
      if (!a.kind) throw new Error('"name" needs "kind"');
      const ref = await refOf(c.id, a.kind);
      const ns = place(ref, a.namespace);
      list = await api.events(c.id, ns, (await read(c, ref, ns, a.name)).metadata.uid);
    } else list = await api.list(c.id, RESOURCES.events.ref, a.namespace);
    if (a.only_warnings) list = list.filter((e) => e.type === "Warning");
    return list.sort((x, y) => eventTime(y).localeCompare(eventTime(x))).slice(0, a.limit ?? 50).map(eventLine).join("\n") || "There are no events.";
  },

  resource_usage: async (a) => {
    const c = clusterOf(a.cluster);
    const usage = a.of === "nodes" ? await api.nodeMetrics(c.id) : await api.podMetrics(c.id, a.namespace);
    const list = Object.entries(usage).sort(([, x], [, y]) => y.cpu - x.cpu || y.memory - x.memory);
    return list.slice(0, a.limit ?? 50).map(([name, u]) => `${name} cpu ${cores(u.cpu)} memory ${bytes(u.memory)}`).join("\n") || "There is no usage data.";
  },

  apply_yaml: async (a, call) => {
    const c = clusterOf(a.cluster);
    if (a.yaml.includes(HIDDEN)) throw new Error(`the YAML has "${HIDDEN}", which is where the app hid a secret; applying it would destroy the real value`);
    // O próprio cluster diz como cada recurso ficaria, sem gravar.
    const preview = await api.applyYaml(c.id, a.yaml, a.namespace, true);
    if (!preview.length) return "the YAML has no resources";
    if (preview.every((r) => r.ok && r.before != null && r.before === r.after)) return "nothing changed: the cluster already has all of this";
    await call.confirm(tr(`Aplicar em "${contextLabel(c)}"?`, `Apply to "${contextLabel(c)}"?`), applyPreview(preview), tr("Aplicar", "Apply"));
    const results = await api.applyYaml(c.id, a.yaml, a.namespace);
    const text = (r: (typeof results)[number]) => `${r.kind} ${r.namespace ? `${r.namespace}/` : ""}${r.name}`;
    for (const r of results) if (r.ok) call.done(tr(`Aplicado: ${text(r)}`, `Applied: ${text(r)}`));
    const out = results.map((r) => `${text(r)}: ${r.ok ? "applied" : `failed: ${r.message}`}`).join("\n");
    if (results.some((r) => !r.ok)) throw new Error(out);
    return out;
  },

  edit_resource: async (a, call) => {
    if (!!a.yaml === !!a.changes) throw new Error('use "changes" or "yaml"');
    const c = clusterOf(a.cluster);
    const ref = await refOf(c.id, a.kind);
    const ns = place(ref, a.namespace);
    if (ref.kind === "Secret") throw new Error("use set_secret_values for a Secret, so that the user types the values in the window");
    if (a.yaml?.includes(HIDDEN)) throw new Error(`the YAML has "${HIDDEN}"; use "changes" to change only other parts`);
    const [before, yaml] = await Promise.all([read(c, ref, ns, a.name), api.yaml(c.id, ref, ns, a.name)]);
    const next = a.yaml ?? replaceParts(yaml, a.changes);
    if (next.trim() === yaml.trim()) return "nothing changed: the YAML is the same";
    await call.confirm(tr(`Editar ${ref.kind} "${a.name}"?`, `Edit ${ref.kind} "${a.name}"?`), [on(c, ns), diff(yaml, next)], tr("Salvar", "Save"));
    const after = await replace(c, ref, ns, a.name, before, next);
    call.done(tr(`${ref.kind} "${a.name}" editado`, `${ref.kind} "${a.name}" edited`), undoTo(c, ref, ns, a.name, before, after));
    return `saved ${ref.kind} ${a.name}`;
  },

  set_secret_values: setSecret,

  delete_resources: async (a, call) => {
    const c = clusterOf(a.cluster);
    const ref = await refOf(c.id, a.kind);
    const ns = place(ref, a.namespace);
    const names = [...new Set<string>(a.names)];
    // Um nome errado aparece antes de a pessoa confirmar.
    const objects = await Promise.all(names.map((n) => read(c, ref, ns, n)));
    const together = await deletedTogether(c.id, ref, ns, objects);
    await call.confirm(
      names.length === 1 ? tr(`Excluir ${ref.kind} "${names[0]}"?`, `Delete ${ref.kind} "${names[0]}"?`) : tr(`Excluir ${names.length} ${ref.plural}?`, `Delete ${names.length} ${ref.plural}?`),
      [on(c, ns), ...names, ...together, ...(a.force ? [tr("Sem esperar os pods terminarem.", "Without waiting for the pods to finish.")] : []), tr("Isso não pode ser desfeito.", "This can't be undone.")],
      tr("Excluir", "Delete"),
    );
    for (const n of names) {
      await api.remove(c.id, ref, ns, n, !!a.force);
      call.done(tr(`${ref.kind} "${n}" excluído`, `${ref.kind} "${n}" deleted`));
      setState((s) => (s.detail?.name === n && s.detail.ref.kind === ref.kind ? { detail: null } : {}));
    }
    return `deleted: ${names.join(", ")}`;
  },

  scale: async (a, call) => {
    const { c, ref } = await target(a, ["Deployment", "StatefulSet", "ReplicaSet"]);
    const before = (await read(c, ref, a.namespace, a.name)).spec?.replicas ?? 0;
    if (before === a.replicas) return `it already has ${before} replica(s)`;
    await call.confirm(tr(`Escalar ${ref.kind} "${a.name}"?`, `Scale ${ref.kind} "${a.name}"?`), [on(c, a.namespace), tr(`${before} → ${a.replicas} réplicas`, `${before} → ${a.replicas} replicas`)], tr("Escalar", "Scale"));
    await api.scale(c.id, ref, a.namespace, a.name, a.replicas);
    call.done(
      `${ref.kind} "${a.name}": ${before} → ${a.replicas}`,
      restore(async () => (await read(c, ref, a.namespace, a.name)).spec?.replicas, a.replicas, () => api.scale(c.id, ref, a.namespace, a.name, before)),
    );
    return `${before} → ${a.replicas} replicas`;
  },

  restart_rollout: async (a, call) => {
    if (!!a.name === !!a.names) throw new Error('use "name" or "names"');
    const names = [...new Set<string>(a.names ?? [a.name])];
    const { c, ref } = await target(a, ["Deployment", "StatefulSet", "DaemonSet"]);
    // A wrong name shows up before the user confirms.
    await Promise.all(names.map((n) => read(c, ref, a.namespace, n)));
    await call.confirm(
      names.length === 1 ? tr(`Reiniciar ${ref.kind} "${names[0]}"?`, `Restart ${ref.kind} "${names[0]}"?`) : tr(`Reiniciar ${names.length} ${ref.plural}?`, `Restart ${names.length} ${ref.plural}?`),
      [on(c, a.namespace), ...(names.length > 1 ? names : []), tr("Os pods são recriados aos poucos.", "The pods are recreated gradually.")],
      tr("Reiniciar", "Restart"),
    );
    for (const n of names) {
      await api.restart(c.id, ref, a.namespace, n);
      call.done(tr(`${ref.kind} "${n}" reiniciado`, `${ref.kind} "${n}" restarted`));
    }
    return "the pods are being recreated; use list_resources to follow";
  },

  run_cronjob: async (a, call) => {
    const c = clusterOf(a.cluster);
    await call.confirm(tr(`Executar o CronJob "${a.name}" agora?`, `Run the CronJob "${a.name}" now?`), [on(c, a.namespace)], tr("Executar", "Run"));
    const job = await api.triggerCronJob(c.id, a.namespace, a.name);
    call.done(tr(`Job "${job}" criado`, `Job "${job}" created`));
    return `created the job ${job}`;
  },

  suspend_cronjob: async (a, call) => {
    const c = clusterOf(a.cluster);
    const ref = RESOURCES.cronjobs.ref;
    const state = async () => !!(await read(c, ref, a.namespace, a.name)).spec?.suspend;
    if ((await state()) === a.suspend) return a.suspend ? "it is already suspended" : "it is not suspended";
    const set = async (suspend: boolean) => {
      const [r] = await api.applyYaml(c.id, JSON.stringify({ apiVersion: "batch/v1", kind: "CronJob", metadata: { name: a.name, namespace: a.namespace }, spec: { suspend } }), a.namespace);
      if (!r?.ok) throw new Error(r?.message ?? "the cluster did not answer");
    };
    await call.confirm(a.suspend ? tr(`Suspender o CronJob "${a.name}"?`, `Suspend the CronJob "${a.name}"?`) : tr(`Retomar o CronJob "${a.name}"?`, `Resume the CronJob "${a.name}"?`), [on(c, a.namespace)], a.suspend ? tr("Suspender", "Suspend") : tr("Retomar", "Resume"));
    await set(a.suspend);
    call.done(a.suspend ? tr(`CronJob "${a.name}" suspenso`, `CronJob "${a.name}" suspended`) : tr(`CronJob "${a.name}" retomado`, `CronJob "${a.name}" resumed`), restore(state, a.suspend, () => set(!a.suspend)));
    return a.suspend ? "suspended" : "resumed";
  },

  set_node_schedulable: async (a, call) => {
    const c = clusterOf(a.cluster);
    const ref = RESOURCES.nodes.ref;
    const blocked = async () => !!(await read(c, ref, null, a.node)).spec?.unschedulable;
    if ((await blocked()) === !a.schedulable) return a.schedulable ? "it already receives new pods" : "it already does not receive new pods";
    await call.confirm(a.schedulable ? tr(`Deixar o nó "${a.node}" receber pods?`, `Let the node "${a.node}" receive pods?`) : tr(`Parar de mandar pods novos para o nó "${a.node}"?`, `Stop sending new pods to the node "${a.node}"?`), [on(c)], tr("Confirmar", "Confirm"));
    await api.cordon(c.id, a.node, !a.schedulable);
    call.done(a.schedulable ? tr(`Nó "${a.node}" recebe pods`, `Node "${a.node}" receives pods`) : tr(`Nó "${a.node}" não recebe pods novos`, `Node "${a.node}" receives no new pods`), restore(blocked, !a.schedulable, () => api.cordon(c.id, a.node, a.schedulable)));
    return a.schedulable ? "the node receives new pods" : "the node receives no new pods";
  },

  drain_node: async (a, call) => {
    const c = clusterOf(a.cluster);
    await read(c, RESOURCES.nodes.ref, null, a.node);
    await call.confirm(
      tr(`Drenar o nó "${a.node}"?`, `Drain the node "${a.node}"?`),
      [on(c), tr("O nó para de receber pods e os que estão nele são despejados (DaemonSets e pods estáticos ficam).", "The node stops receiving pods and the ones on it are evicted (DaemonSets and static pods stay).")],
      tr("Drenar", "Drain"),
    );
    const r = await api.drain(c.id, a.node);
    call.done(tr(`Nó "${a.node}" drenado`, `Node "${a.node}" drained`));
    return `evicted ${r.evicted.length}: ${r.evicted.join(", ") || "none"}\nskipped ${r.skipped.length}\nfailed ${r.failed.length}${r.failed.length ? `: ${r.failed.join("; ")}` : ""}`;
  },
};
