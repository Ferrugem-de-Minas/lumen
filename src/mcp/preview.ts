import { api } from "../api";
import { RESOURCES } from "../features/resources/catalog";
import { tr } from "../lib/i18n";
import type { ApplyResult, KObject, ResourceRef } from "../api/types";
import { HIDDEN, message } from "./bridge";
import { diff } from "./cluster";

// O que as janelas de confirmação mostram antes de mudar o cluster.

const R = RESOURCES;
/** Tipos que costumam ter dono, como os pods de um Deployment ou o que um operador cria. */
const OWNED = [R.deployments, R.statefulsets, R.daemonsets, R.replicasets, R.jobs, R.cronjobs, R.pods, R.services, R.ingresses, R.configmaps, R.secrets, R.pvc].map((d) => d.ref);
/** Tipos que nunca são donos de outros. */
const ALONE = ["Pod", "ConfigMap", "Secret", "Ingress", "Event", "Role", "RoleBinding", "ClusterRoleBinding", "ServiceAccount", "NetworkPolicy", "StorageClass"];
const MAX_NAMES = 15;

/**
 * Troca os valores dos Secrets por um número: o mesmo valor recebe o mesmo número, e assim dá
 * para ver que ele mudou sem mostrar qual é.
 */
export function secretMasker() {
  const seen = new Map<string, number>();
  const token = (v: string) => `${HIDDEN} #${seen.get(v) ?? seen.set(v, seen.size + 1).get(v)}`;
  return (yaml: string, onlySeen = false) =>
    yaml
      .split(/^(?=---)/m)
      .map((doc) => {
        if (!/^kind: *["']?Secret["']? *$/m.test(doc)) return doc;
        return doc.replace(/^(data|stringData): *\n((?:[ \t]+.*(?:\n|$)|\n)*)/gm, (_, head: string, body: string) => {
          const indent = /^[ \t]+/.exec(body)?.[0] ?? "  ";
          // Cada chave com o valor, inclusive o que continua nas linhas de baixo.
          const entries = body.split(new RegExp(`^(?=${indent}[^ \\t#])`, "m"));
          return `${head}:\n${entries
            .map((entry) => {
              const m = /^([ \t]+[^:\n]+:)([\s\S]*)$/.exec(entry);
              const value = m?.[2].trim().replace(/^(["'])([\s\S]*)\1$/, "$2");
              return !m || !value || (onlySeen && !seen.has(value)) ? entry : `${m[1]} ${token(value)}\n`;
            })
            .join("")}`;
        });
      })
      .join("");
}

/** Um item por documento, a partir da simulação feita pelo próprio cluster. */
export function applyPreview(results: ApplyResult[]): string[] {
  const mask = secretMasker();
  return results.map((r) => {
    const name = `${r.kind} ${r.namespace ? `${r.namespace}/` : ""}${r.name}`;
    const doc = (r.doc ?? "").trim();
    if (!r.ok) return `${name} · ${tr("não deu para simular", "couldn't be simulated")}: ${r.message}\n${doc}`;
    if (r.before == null) return `${name} · ${tr("novo", "new")}\n${doc}`;
    const [before, after] = [mask(r.before), mask(r.after ?? "", true)];
    return before === after ? `${name} · ${tr("sem mudanças", "no changes")}` : `${name} · ${tr("muda", "changes")}\n${diff(before, after)}`;
  });
}

const names = (kind: string, list: KObject[], ns: string | null) => {
  const text = list.slice(0, MAX_NAMES).map((o) => (o.metadata.namespace && o.metadata.namespace !== ns ? `${o.metadata.namespace}/` : "") + o.metadata.name);
  return `${kind} (${list.length}): ${text.join(", ")}${list.length > MAX_NAMES ? ", …" : ""}`;
};

/** O que o cluster apaga junto. Nunca impede a exclusão: o que não deu para conferir é avisado. */
export async function deletedTogether(ctx: string, ref: ResourceRef, ns: string | null, objects: KObject[]): Promise<string[]> {
  const out: string[] = [];
  const failed: string[] = [];
  const listed = (refs: ResourceRef[], where: string | null) =>
    Promise.all(
      refs.map(async (r) => {
        try {
          return { kind: r.kind, list: await api.list(ctx, r, where) };
        } catch {
          failed.push(r.kind);
          return { kind: r.kind, list: [] as KObject[] };
        }
      }),
    );
  let volumes: KObject[] = [];

  if (ref.kind === "Namespace") {
    for (const o of objects) {
      const inside = (await listed(OWNED, o.metadata.name)).filter((k) => k.list.length);
      volumes.push(...(inside.find((k) => k.kind === "PersistentVolumeClaim")?.list ?? []));
      out.push([tr(`Apaga tudo o que está em "${o.metadata.name}":`, `Deletes everything in "${o.metadata.name}":`), ...inside.map((k) => names(k.kind, k.list, o.metadata.name)), tr("e os outros tipos de recurso.", "and the other kinds of resources.")].join("\n"));
    }
  } else if (ref.kind === "CustomResourceDefinition") {
    for (const o of objects) {
      const s = o.spec ?? {};
      const version = (s.versions ?? []).find((v: any) => v.storage) ?? s.versions?.[0];
      const [k] = await listed([{ group: s.group, version: version?.name, kind: s.names?.kind, plural: s.names?.plural, namespaced: s.scope === "Namespaced" }], null);
      if (k.list.length) out.push(`${tr("Apaga junto, em todo o cluster:", "Also deletes, in the whole cluster:")}\n${names(k.kind, k.list, null)}`);
    }
  } else if (ref.kind === "PersistentVolumeClaim") volumes = objects;
  else if (!ALONE.includes(ref.kind)) {
    const all = await listed(OWNED, ns);
    const gone = new Set(objects.map((o) => o.metadata.uid));
    const chosen = new Set(gone);
    // Os donos formam uma cadeia: Deployment, ReplicaSet, pods.
    for (let size = 0; size !== gone.size; ) {
      size = gone.size;
      for (const { list } of all) for (const o of list) {
        const owners: { uid: string }[] = o.metadata.ownerReferences ?? [];
        // Com outro dono ainda vivo, o cluster mantém o recurso.
        if (owners.length && owners.every((w) => gone.has(w.uid))) gone.add(o.metadata.uid);
      }
    }
    const together = all.map((k) => ({ ...k, list: k.list.filter((o) => gone.has(o.metadata.uid) && !chosen.has(o.metadata.uid)) })).filter((k) => k.list.length);
    volumes = together.find((k) => k.kind === "PersistentVolumeClaim")?.list ?? [];
    if (together.length) out.push([tr("Apaga junto:", "Also deletes:"), ...together.map((k) => names(k.kind, k.list, ns))].join("\n"));
  }

  const bound = volumes.filter((v) => v.spec?.volumeName);
  if (bound.length) {
    const [pv] = await listed([R.pv.ref], null);
    const lost = bound.filter((v) => pv.list.some((p) => p.metadata.name === v.spec.volumeName && p.spec?.persistentVolumeReclaimPolicy === "Delete"));
    if (lost.length) out.push(tr(`Os dados destes volumes são apagados: ${lost.map((v) => v.metadata.name).join(", ")}`, `The data of these volumes is deleted: ${lost.map((v) => v.metadata.name).join(", ")}`));
  }
  if (failed.length) out.push(tr(`Não deu para conferir: ${failed.join(", ")}`, `Couldn't be checked: ${failed.join(", ")}`));
  return out;
}

/** O que muda nos recursos ao voltar uma release. */
export async function rollbackPreview(ctx: string, namespace: string, release: string, revision: number): Promise<string> {
  try {
    const [now, then] = await Promise.all([api.helmManifest(ctx, namespace, release), api.helmManifest(ctx, namespace, release, revision)]);
    const mask = secretMasker();
    const [a, b] = [mask(now.trim()), mask(then.trim())];
    return a === b ? tr("Os recursos ficam iguais aos de agora.", "The resources stay the same as now.") : diff(a, b);
  } catch (e) {
    return tr(`Não deu para comparar com a revisão atual: ${message(e)}`, `Couldn't compare with the current revision: ${message(e)}`);
  }
}
