/** Clusters, tipos de recurso e textos que as ferramentas do MCP compartilham. */
import { api } from "../api";
import { RESOURCES } from "../features/resources/catalog";
import { nodeRoles, nodeStatus, podReady, podRestarts, podStatus, workloadReady } from "../lib/status";
import { contextLabel, getState, setState } from "../state/store";
import type { ContextInfo, KObject, ResourceRef } from "../api/types";
import { find, HIDDEN, hideText } from "./bridge";

export const clusterInfo = (wanted: string): ContextInfo => find(getState().contexts, wanted, (c) => [c.id, contextLabel(c), c.name], "cluster");

/** O cluster pedido, ou o aberto na janela. Precisa estar conectado. */
export function clusterOf(wanted?: string): ContextInfo {
  const { active, statuses, contexts } = getState();
  if (!wanted && !active) throw new Error("no cluster is open in the window; use connect_cluster or pass \"cluster\"");
  const c = wanted ? clusterInfo(wanted) : contexts.find((x) => x.id === active);
  if (!c) throw new Error("the cluster open in the window is no longer in the kubeconfigs; use list_clusters");
  const status = statuses[c.id]?.status;
  if (status !== "connected") throw new Error(`"${contextLabel(c)}" is not connected${status ? ` (${status})` : ""}; use connect_cluster`);
  return c;
}

const SHORT: Record<string, string> = {
  po: "pods", deploy: "deployments", sts: "statefulsets", ds: "daemonsets", rs: "replicasets", cj: "cronjobs", svc: "services", ing: "ingresses", ns: "namespaces", no: "nodes",
  cm: "configmaps", sa: "serviceaccounts", ev: "events", pvc: "persistentvolumeclaims", pv: "persistentvolumes", sc: "storageclasses", netpol: "networkpolicies", crd: "customresourcedefinitions",
  hpa: "horizontalpodautoscalers", pdb: "poddisruptionbudgets", quota: "resourcequotas", limits: "limitranges", pc: "priorityclasses",
};

export async function kinds(ctx: string) {
  const known = getState().apiResources[ctx];
  if (known?.length) return known;
  const list = await api.apiResources(ctx);
  setState((s) => ({ apiResources: { ...s.apiResources, [ctx]: list } }));
  return list;
}

export async function refOf(ctx: string, wanted: string): Promise<ResourceRef> {
  const w = wanted.trim().toLowerCase();
  const name = SHORT[w] ?? w;
  // "widgets.example.com" escolhe o grupo.
  const is = (r: ResourceRef) => [r.kind.toLowerCase(), r.plural.toLowerCase(), `${r.plural}.${r.group}`.toLowerCase(), `${r.kind}.${r.group}`.toLowerCase()].includes(name);
  const builtin = Object.values(RESOURCES).find((d) => is(d.ref));
  if (builtin) return builtin.ref;
  const found = (await kinds(ctx)).filter(is);
  const groups = [...new Set(found.map((r) => r.group))];
  if (groups.length > 1) throw new Error(`"${wanted}" exists in more than one group: ${groups.map((g) => `${found[0].plural}.${g}`).join(", ")}`);
  if (!found.length) throw new Error(`the cluster has no kind "${wanted}"; see list_kinds`);
  const { group, version, kind, plural, namespaced } = found[0];
  return { group, version, kind, plural, namespaced };
}

/** Recurso com namespace precisa dizer qual. */
export function place(ref: ResourceRef, namespace?: string): string | null {
  if (!ref.namespaced) return null;
  if (!namespace) throw new Error(`missing "namespace": ${ref.kind} belongs to one`);
  return namespace;
}

// ---------- uma linha por recurso ----------

const age = (iso?: string) => {
  if (!iso) return "";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  return s < 120 ? `${Math.floor(s)}s` : s < 7200 ? `${Math.floor(s / 60)}m` : s < 172_800 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86_400)}d`;
};

function details(o: KObject): { text: string; bad?: boolean } {
  const s = o.status ?? {};
  switch (o.kind) {
    case "Pod": {
      const st = podStatus(o);
      return { text: `${st.text} ready ${podReady(o)} restarts ${podRestarts(o)}${o.spec?.nodeName ? ` on ${o.spec.nodeName}` : ""}`, bad: st.tone === "bad" || st.tone === "warn" };
    }
    case "Deployment":
    case "StatefulSet":
    case "ReplicaSet":
    case "DaemonSet":
    case "Job": {
      const st = workloadReady(o);
      return { text: `${o.kind === "Job" ? "" : "ready "}${st.text}`, bad: st.tone === "bad" || st.tone === "warn" };
    }
    case "CronJob":
      return { text: `"${o.spec?.schedule}"${o.spec?.suspend ? " suspended" : ""}${s.lastScheduleTime ? ` last run ${age(s.lastScheduleTime)} ago` : ""}` };
    case "Node": {
      const st = nodeStatus(o);
      return { text: `${st.text} ${nodeRoles(o)} ${s.nodeInfo?.kubeletVersion ?? ""}`, bad: st.tone !== "ok" };
    }
    case "Service":
      return { text: `${o.spec?.type} ${o.spec?.clusterIP ?? ""} ports ${(o.spec?.ports ?? []).map((p: any) => `${p.port}/${p.protocol ?? "TCP"}`).join(", ")}` };
    case "Ingress":
      return { text: (o.spec?.rules ?? []).map((r: any) => r.host ?? "*").join(", ") };
    case "Secret":
    case "ConfigMap":
      return { text: `${o.type ? `${o.type} ` : ""}keys: ${Object.keys(o.data ?? {}).join(", ") || "none"}` };
    case "Event":
      return { text: `${o.type} ${o.reason} ${o.involvedObject?.kind}/${o.involvedObject?.name}: ${o.message}${(o.count ?? 1) > 1 ? ` (×${o.count})` : ""}`, bad: o.type === "Warning" };
    default:
      return { text: s.phase ?? "" };
  }
}

export const eventTime = (o: KObject) => o.lastTimestamp ?? o.eventTime ?? o.metadata.creationTimestamp ?? "";
export const eventLine = (o: KObject) => `${age(eventTime(o))} ago ${o.metadata.namespace ? `${o.metadata.namespace} ` : ""}${hideText(details({ ...o, kind: "Event" }).text)}`;
export const isBad = (o: KObject) => !!details(o).bad;
export const line = (o: KObject) => `${o.metadata.namespace ? `${o.metadata.namespace}/` : ""}${o.metadata.name} ${hideText(details(o).text)} ${age(o.metadata.creationTimestamp)}`.replace(/ +/g, " ");

// ---------- YAML sem segredos ----------

/** `- name: DB_PASSWORD` com o valor na linha de baixo: o nome é que diz se é segredo. */
const ENV = /(name: *["']?[\w.-]*(?:password|passwd|senha|secret|token|api_?key|private_?key|credential)[\w.-]*["']? *\n\s*value: *)(?!["']{2})([^\n]+)/gi;

export const hideYaml = (yaml: string) => hideText(yaml.replace(ENV, `$1${HIDDEN}`));

/** Um Secret só mostra os nomes das chaves e o tamanho dos valores. */
export function hideSecret(o: KObject): KObject {
  const size = (m?: Record<string, string>, b64 = true) =>
    m && Object.fromEntries(Object.entries(m).map(([k, v]) => [k, `${HIDDEN} (${b64 ? Math.floor((v.replace(/=+$/, "").length * 3) / 4) : v.length} bytes)`]));
  const annotations = { ...o.metadata.annotations };
  // Guarda uma cópia inteira do que foi aplicado.
  if (annotations["kubectl.kubernetes.io/last-applied-configuration"]) annotations["kubectl.kubernetes.io/last-applied-configuration"] = HIDDEN;
  return { ...o, metadata: { ...o.metadata, annotations }, ...(o.data && { data: size(o.data) }), ...(o.stringData && { stringData: size(o.stringData, false) }) };
}

/** O que a pessoa controla num recurso: o resto o cluster muda sozinho o tempo todo. */
export function essence(o: KObject) {
  const { metadata, status: _, ...rest } = o;
  return { ...rest, labels: metadata.labels };
}

/** Só as linhas que mudaram, com um pouco em volta. */
export function diff(before: string, after: string): string {
  const [a, b] = [before.split("\n"), after.split("\n")];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const [x, y] = [a.slice(start, a.length - end), b.slice(start, b.length - end)];
  const out: string[] = a.slice(Math.max(0, start - 2), start).map((l) => `  ${l}`);
  if (x.length * y.length > 400_000) return [...out, ...x.map((l) => `- ${l}`), ...y.map((l) => `+ ${l}`)].join("\n");
  // Maior subsequência comum, para mudanças espalhadas não virarem um bloco só.
  const t = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) t[i][j] = x[i] === y[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  const body: { mark: string; text: string }[] = [];
  for (let i = 0, j = 0; i < x.length || j < y.length; ) {
    if (i < x.length && j < y.length && x[i] === y[j]) body.push({ mark: " ", text: x[(j++, i++)] });
    else if (j >= y.length || (i < x.length && t[i + 1][j] >= t[i][j + 1])) body.push({ mark: "-", text: x[i++] });
    else body.push({ mark: "+", text: y[j++] });
  }
  let skipped = false;
  body.forEach((l, i) => {
    const near = l.mark !== " " || body.slice(Math.max(0, i - 2), i + 3).some((n) => n.mark !== " ");
    if (near) out.push(`${l.mark} ${l.text}`);
    else if (!skipped) out.push("  …");
    skipped = !near;
  });
  return [...out, ...a.slice(a.length - end, a.length - end + 2).map((l) => `  ${l}`)].join("\n");
}

/** Troca trechos exatos. Cada um precisa aparecer uma vez só. */
export function replaceParts(text: string, changes: { old_text: string; new_text: string }[]): string {
  return changes.reduce((now, { old_text, new_text }) => {
    if (new_text.includes(HIDDEN)) throw new Error(`new_text has "${HIDDEN}", which is where the app hid a secret`);
    const times = old_text ? now.split(old_text).length - 1 : 0;
    if (times !== 1) throw new Error(`old_text ${times ? `occurs ${times} times` : "was not found"}: ${old_text.slice(0, 120)}`);
    return now.replace(old_text, () => new_text);
  }, text);
}
