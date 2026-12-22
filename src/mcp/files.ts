/** Files of containers, windows and usage history. */
import { api } from "../api";
import { errCode } from "../api/gateway";
import { RESOURCES } from "../features/resources/catalog";
import { bytes, cores } from "../lib/format";
import { tr } from "../lib/i18n";
import { summary } from "../lib/usage";
import { openFiles } from "../services/dock";
import { joinPath, startCopy } from "../services/transfers";
import { contextLabel, getState } from "../state/store";
import type { FileTarget, HistoryTarget, KObject } from "../api/types";
import { absolute, type Args, type Call, type Handler } from "./bridge";
import { clusterInfo, clusterOf } from "./cluster";

/** Temporary containers already accepted by the user, by cluster and pod. */
const helpers = new Map<string, string>();

function inPod(path: string): string {
  if (!path.startsWith("/")) throw new Error(`the path in the pod must be absolute: "${path}"`);
  return path;
}

async function target(ctx: string, a: Args, path: string): Promise<{ pod: KObject; t: FileTarget; key: string }> {
  const pod = await api.get(ctx, RESOURCES.pods.ref, a.namespace, a.pod);
  const names: string[] = (pod.spec?.containers ?? []).map((c: any) => c.name);
  if (a.container && !names.includes(a.container)) throw new Error(`container not found: "${a.container}". There is: ${names.join(", ")}`);
  const container = a.container ?? names[0];
  const key = `${ctx}/${pod.metadata.uid}/${container}`;
  return { pod, key, t: { namespace: a.namespace, pod: a.pod, container, helper: helpers.get(key) ?? null, path: inPod(path) } };
}

/** Lists a folder. Without a shell in the container, asks to add the temporary one. */
async function list(c: { id: string }, key: string, t: FileTarget, call: Call) {
  try {
    return await api.filesList(c.id, t);
  } catch (e) {
    if (errCode(e) !== "no_shell" || t.helper) throw e;
    await call.confirm(
      tr(`Pôr um container temporário em "${t.pod}"?`, `Add a temporary container to "${t.pod}"?`),
      [`${t.namespace} · ${t.container}`, getState().settings?.debugImage ?? "", tr("O container não tem shell, e este enxerga os arquivos dele. Ele para sozinho em 4 horas, mas continua na lista do pod até o pod ser recriado.", "The container has no shell, and this one sees its files. It stops by itself in 4 hours, but stays listed in the pod until the pod is recreated.")],
      tr("Adicionar", "Add"),
    );
    t.helper = await api.filesAddHelper(c.id, t);
    helpers.set(key, t.helper);
    call.done(tr(`Container temporário em "${t.pod}"`, `Temporary container in "${t.pod}"`));
    return api.filesList(c.id, t);
  }
}

async function copy(ctx: string, way: "download" | "upload", t: FileTarget, local: string, dir: boolean, call: Call): Promise<number> {
  const c = await startCopy(ctx, way, t, local, dir);
  call.onCancel(() => void api.filesCancel(c.id));
  return c.done;
}

const parts = (path: string) => {
  const clean = path.replace(/\/+$/, "");
  const i = clean.lastIndexOf("/");
  return { folder: clean.slice(0, i) || "/", name: clean.slice(i + 1) };
};

export const fileTools: Record<string, Handler> = {
  list_pod_files: async (a, call) => {
    const c = clusterOf(a.cluster);
    const { key, t } = await target(c.id, a, a.path ?? "/");
    const l = await list(c, key, t, call);
    const rows = l.entries.slice(0, 500).map((e) => `${e.kind === "dir" ? "d" : e.kind === "link" ? "l" : e.kind === "file" ? "-" : "?"}${e.mode} ${e.owner} ${e.size} ${new Date(e.modified * 1000).toISOString()} ${e.name}${e.link ? ` -> ${e.link}` : ""}`);
    return [l.path, ...rows, ...(l.entries.length > rows.length ? [`… and ${l.entries.length - rows.length} more`] : [])].join("\n");
  },

  copy_from_pod: async (a, call) => {
    const c = clusterOf(a.cluster);
    const local = absolute(a.to);
    const { folder, name } = parts(inPod(a.path));
    if (!name) throw new Error('"path" must be a file or folder inside the pod, not "/"');
    const { key, t } = await target(c.id, a, folder);
    const found = await list(c, key, t, call);
    const e = found.entries.find((x) => x.name === name);
    if (!e) throw new Error(`"${name}" was not found in ${found.path}`);
    let dir = e.kind === "dir";
    const path = joinPath(found.path, name);
    if (e.kind === "link") dir = await api.filesList(c.id, { ...t, path }).then(() => true, () => false);
    await call.confirm(
      tr(`Copiar de "${a.pod}" para este computador?`, `Copy from "${a.pod}" to this computer?`),
      [`${path}${e.kind === "file" ? ` (${bytes(e.size)})` : ""}`, `→ ${local}`, dir ? tr("Uma pasta inteira. O destino ainda não pode existir.", "A whole folder. The destination must not exist yet.") : tr("Se o arquivo já existir, será substituído.", "If the file already exists, it will be replaced.")],
      tr("Copiar", "Copy"),
    );
    const n = await copy(c.id, "download", { ...t, path }, local, dir, call);
    call.done(tr(`${name} copiado de "${a.pod}" para ${local}`, `${name} copied from "${a.pod}" to ${local}`));
    return `copied ${n} bytes to ${local}`;
  },

  copy_to_pod: async (a, call) => {
    const c = clusterOf(a.cluster);
    const local = absolute(a.from);
    const { key, t } = await target(c.id, a, a.folder);
    const there = await list(c, key, t, call);
    const name = local.split(/[\\/]/).filter(Boolean).pop() ?? local;
    const old = there.entries.find((e) => e.name === name);
    await call.confirm(
      tr(`Enviar para "${a.pod}"?`, `Send to "${a.pod}"?`),
      [local, `→ ${contextLabel(c)} · ${a.namespace} · ${t.container}: ${joinPath(there.path, name)}`, ...(old ? [old.kind === "dir" ? tr("A pasta já existe: os arquivos com o mesmo nome serão substituídos.", "The folder already exists: files with the same name will be replaced.") : tr("O arquivo que está lá será substituído.", "The file there will be replaced.")] : [])],
      tr("Enviar", "Send"),
    );
    const n = await copy(c.id, "upload", { ...t, path: there.path }, local, false, call);
    call.done(tr(`${name} enviado para "${a.pod}"`, `${name} sent to "${a.pod}"`));
    return `copied ${n} bytes to ${joinPath(there.path, name)}`;
  },

  open_files: async (a) => {
    const c = clusterOf(a.cluster);
    const { pod, t } = await target(c.id, a, "/");
    openFiles(c.id, pod, t.container);
    return "opened in the window";
  },

  usage_history: async (a) => {
    const c = clusterOf(a.cluster);
    const need = (k: string) => {
      if (!a[k]) throw new Error(`missing "${k}"`);
      return a[k] as string;
    };
    const of: string = a.of;
    const t: HistoryTarget =
      of === "cluster" ? { type: "cluster" }
      : of === "node" ? { type: "node", name: need("name") }
      : of === "pod" ? { type: "pod", namespace: need("namespace"), name: need("name") }
      : { type: "workload", namespace: need("namespace"), kind: need("kind"), name: need("name") };
    const hours = a.hours ?? 1;
    const series = await api.history(c.id, t, Math.round(hours * 3600));
    if (!series.length) return "the Prometheus has no data about this in this period";
    const points = Math.max(2, a.points ?? 12);
    return series
      .map((s) => {
        const cpu = summary(s.samples, "cpu")!;
        const mem = summary(s.samples, "memory")!;
        const every = Math.max(1, Math.ceil(s.samples.length / points));
        const rows = s.samples.filter((_, i) => i % every === 0 || i === s.samples.length - 1).map((p) => `  ${new Date(p.t).toISOString()} cpu ${cores(p.cpu)} memory ${bytes(p.memory)}`);
        return [`${s.name || of}: cpu avg ${cores(cpu.avg)} max ${cores(cpu.max)} now ${cores(cpu.last)}; memory avg ${bytes(mem.avg)} max ${bytes(mem.max)} now ${bytes(mem.last)}`, ...rows].join("\n");
      })
      .join("\n");
  },

  open_window: async (a, call) => {
    const c = a.cluster ? clusterInfo(a.cluster) : null;
    const label = await api.windowOpen(c?.id, a.page?.trim().toLowerCase() || null);
    call.done(tr(`Janela aberta${c ? ` em "${contextLabel(c)}"` : ""}`, `Window opened${c ? ` on "${contextLabel(c)}"` : ""}`), async () => {
      if (!(await api.windowList()).includes(label)) return false;
      await api.windowClose(label);
      return true;
    });
    return `opened the window ${label}`;
  },

  list_windows: async () => (await api.windowList()).map((l) => (l === "main" ? "main (the one these tools control)" : l)).join("\n"),

  close_window: async (a, call) => {
    if (a.window === "main") throw new Error("the main window can't be closed from here");
    if (!(await api.windowList()).includes(a.window)) throw new Error("window not found; see list_windows");
    await call.confirm(tr("Fechar a outra janela do Lumen?", "Close the other Lumen window?"), [a.window, tr("Os terminais e logs abertos nela são encerrados.", "The terminals and logs open in it are ended.")], tr("Fechar", "Close"));
    await api.windowClose(a.window);
    call.done(tr("Janela fechada", "Window closed"));
    return "closed";
  },
};
