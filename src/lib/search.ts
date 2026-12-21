import type { KObject } from "../api/types";
import { nodeStatus, podStatus } from "./status";

/**
 * Search used by the resource lists and by the `list_resources` tool.
 *
 * - `text` looks in every field (name, namespace, labels, status, node, IPs, images, owners...);
 * - `field:text` looks in one field: name, ns, status, node, ip, image, container, owner, label;
 * - `key=value` matches a label, `key!=value` excludes it;
 * - `-text` (or `-field:text`) excludes what matches;
 * - `"two words"` searches the phrase, `/regex/` a regular expression.
 *
 * Every term must match (AND). Case doesn't matter.
 */

export const FIELDS = ["name", "namespace", "status", "node", "ip", "image", "container", "owner", "label"] as const;
export type Field = (typeof FIELDS)[number];

const ALIASES: Record<string, Field> = {
  ns: "namespace",
  l: "label",
  labels: "label",
  img: "image",
  images: "image",
  st: "status",
  containers: "container",
  ips: "ip",
};

export interface Term {
  field?: Field;
  negate: boolean;
  /** Text in lower case, or a regular expression. */
  value: string | RegExp;
  /** `key=value` / `key!=value` on labels. */
  label?: { key: string; value: string };
}

const TOKEN = /-?(?:[a-z]+:)?(?:"[^"]*"?|\/(?:\\.|[^/\\])*\/?|\S+)/gi;

export function parseQuery(q: string): Term[] {
  const terms: Term[] = [];
  for (const raw of q.match(TOKEN) ?? []) {
    let t = raw;
    const negate = t.length > 1 && t.startsWith("-");
    if (negate) t = t.slice(1);
    let field: Field | undefined;
    const m = /^([a-z]+):(.*)$/i.exec(t);
    const name = m?.[1].toLowerCase();
    if (m && name && ((FIELDS as readonly string[]).includes(name) || ALIASES[name])) {
      field = ALIASES[name] ?? (name as Field);
      t = m[2];
    }
    if (!field) {
      const l = /^([\w./-]+)(!?=)(.*)$/.exec(t);
      if (l && !t.startsWith("/") && !t.startsWith('"')) {
        terms.push({ field: "label", negate: negate || l[2] === "!=", value: `${l[1]}=${l[3]}`.toLowerCase(), label: { key: l[1].toLowerCase(), value: l[3].toLowerCase() } });
        continue;
      }
    }
    const value = valueOf(t);
    if (value === "") continue;
    terms.push({ field, negate, value });
  }
  return terms;
}

function valueOf(t: string): string | RegExp {
  if (t.startsWith('"')) return t.replace(/^"|"$/g, "").toLowerCase();
  if (t.length > 1 && t.startsWith("/")) {
    const body = t.endsWith("/") && t.length > 2 ? t.slice(1, -1) : t.slice(1);
    try {
      return new RegExp(body, "i");
    } catch {
      return t.toLowerCase();
    }
  }
  return t.toLowerCase();
}

/** The values of each field of an object, in lower case. */
export function fieldsOf(o: KObject, kind = o.kind): Record<Field, string[]> {
  const md = o.metadata;
  const status: string[] = [];
  const ip: string[] = [];
  const node: string[] = [];
  const image: string[] = [];
  const container: string[] = [];
  if (kind === "Pod") {
    status.push(podStatus(o).text, o.status?.phase ?? "", o.status?.qosClass ?? "");
    node.push(o.spec?.nodeName ?? "");
    ip.push(o.status?.podIP ?? "", o.status?.hostIP ?? "", ...(o.status?.podIPs ?? []).map((p: any) => p.ip));
  } else if (kind === "Node") {
    status.push(nodeStatus(o).text);
    node.push(md.name);
    ip.push(...(o.status?.addresses ?? []).map((a: any) => a.address));
  } else if (kind === "Event") {
    status.push(o.type ?? "", o.reason ?? "", o.message ?? "");
    node.push(o.source?.host ?? "");
  } else if (typeof o.status?.phase === "string") {
    status.push(o.status.phase);
  }
  const spec = kind === "Pod" ? o.spec : o.spec?.template?.spec ?? o.spec?.jobTemplate?.spec?.template?.spec;
  for (const c of [...(spec?.initContainers ?? []), ...(spec?.containers ?? [])]) {
    if (c?.name) container.push(c.name);
    if (c?.image) image.push(c.image);
  }
  if (kind === "Service") ip.push(o.spec?.clusterIP ?? "", ...(o.spec?.externalIPs ?? []), ...(o.status?.loadBalancer?.ingress ?? []).map((i: any) => i.ip ?? i.hostname));
  const lower = (l: string[]) => l.filter(Boolean).map((s) => String(s).toLowerCase());
  return {
    name: lower([md.name]),
    namespace: lower([md.namespace ?? ""]),
    status: lower(status),
    node: lower(node),
    ip: lower(ip),
    image: lower(image),
    container: lower(container),
    owner: lower((md.ownerReferences ?? []).flatMap((r) => [r.name, `${r.kind}/${r.name}`])),
    label: lower(Object.entries(md.labels ?? {}).map(([k, v]) => `${k}=${v}`)),
  };
}

function hit(values: string[], term: Term): boolean {
  if (term.label) {
    const { key, value } = term.label;
    return values.some((kv) => {
      const i = kv.indexOf("=");
      return kv.slice(0, i) === key && (value === "" || kv.slice(i + 1) === value);
    });
  }
  const v = term.value;
  return values.some((s) => (typeof v === "string" ? s.includes(v) : v.test(s)));
}

export function matchesTerms(fields: Record<Field, string[]>, terms: Term[]): boolean {
  return terms.every((t) => {
    const found = t.field ? hit(fields[t.field], t) : FIELDS.some((f) => hit(fields[f], t));
    return found !== t.negate;
  });
}

/** Filters a list with the search text. The kind comes from each object when not given. */
export function searchObjects<T extends KObject>(list: T[], query: string, kind?: string): T[] {
  const terms = parseQuery(query);
  if (!terms.length) return list;
  return list.filter((o) => matchesTerms(fieldsOf(o, kind ?? o.kind), terms));
}
