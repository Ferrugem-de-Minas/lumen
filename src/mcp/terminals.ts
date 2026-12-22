import { api, logsChannel, termChannel, termExitChannel } from "../api";
import { LOG_KINDS, openLocalTerminal, openLogs, openNodeShell, openPodShell, openWorkloadLogsOf } from "../services/dock";
import { startForward, stopForward } from "../services/forwards";
import { RESOURCES } from "../features/resources/catalog";
import { openTerminals } from "../features/terminal/Terminal";
import { tr } from "../lib/i18n";
import { closeDockTab, contextLabel, getState, setState } from "../state/store";
import type { KObject, LogOptions, ResourceRef, WorkloadRef } from "../api/types";
import { absolute, find, hideText, type Args, type Call, type Handler } from "./bridge";
import { clusterOf, refOf } from "./cluster";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ANSI = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[()][A-Z0-9]|[=>78])/g;

const pod = (ctx: string, a: Args) => api.get(ctx, RESOURCES.pods.ref, a.namespace, a.pod);

async function container(ctx: string, a: Args): Promise<string> {
  const p = await pod(ctx, a);
  const names: string[] = [...(p.spec?.containers ?? []), ...(p.spec?.initContainers ?? [])].map((c: any) => c.name);
  if (a.container && !names.includes(a.container)) throw new Error(`container not found: "${a.container}". There is: ${names.join(", ")}`);
  return a.container ?? names[0];
}

function checkContainer(o: KObject, wanted: string) {
  const spec = o.spec?.template?.spec;
  const names: string[] = [...(spec?.initContainers ?? []), ...(spec?.containers ?? [])].map((x: any) => x.name);
  if (!names.includes(wanted)) throw new Error(`container not found: "${wanted}". There is: ${names.join(", ")}`);
}

/** With "kind" and "name", the logs are of every pod of a workload. */
async function workload(ctx: string, a: Args): Promise<{ w: WorkloadRef; o: KObject; ref: ResourceRef } | null> {
  if (a.pod && (a.kind || a.name)) throw new Error('use "pod", or "kind" and "name"');
  if (a.pod) return null;
  if (!a.kind || !a.name) throw new Error('missing "pod", or "kind" and "name" of a workload');
  const ref = await refOf(ctx, a.kind);
  if (!LOG_KINDS.includes(ref.kind)) throw new Error(`"kind" must be one of: ${LOG_KINDS.join(", ")}`);
  if (a.previous) throw new Error('"previous" only works with "pod"');
  const o = await api.get(ctx, ref, a.namespace, a.name);
  return { w: { namespace: a.namespace, kind: ref.kind, name: a.name }, o, ref };
}

/** Junta os logs que já existem, sem acompanhar. */
async function logs(ctx: string, a: Args, opts: LogOptions, call: Call): Promise<string[]> {
  const lines: string[] = [];
  const id = await api.logsStart(ctx, a.namespace, a.pod, opts);
  return new Promise((resolve, reject) => {
    const end = (finish: () => void) => {
      clearTimeout(timer);
      off();
      finish();
    };
    const timer = setTimeout(() => end(() => (api.logsStop(id), resolve(lines))), 60_000);
    let off = () => {};
    // Mensagens que chegaram antes disparam aqui mesmo, antes de `off` existir.
    let early: (() => void) | null = null;
    const finish = (f: () => void) => (off === noop ? (early = f) : end(f));
    const noop = off;
    off = logsChannel.on(id, (m) => {
      lines.push(...m.lines);
      if (m.done) finish(() => (m.error ? reject(new Error(m.error)) : resolve(lines)));
    });
    if (early) end(early);
    call.onCancel(() => end(() => (api.logsStop(id), reject(new Error("canceled")))));
  });
}

/** Roda num terminal próprio, sem mostrar na tela, e junta a saída até acabar. */
async function exec(ctx: string, a: Args, name: string, call: Call): Promise<string> {
  const id = await api.termPod(ctx, a.namespace, a.pod, name, ["sh", "-c", a.command]);
  const decoder = new TextDecoder();
  let out = "";
  const offData = termChannel.on(id, (m) => {
    out += decoder.decode(Uint8Array.from(atob(m.data), (c) => c.charCodeAt(0)), { stream: true });
    if (out.length > 2_000_000) out = out.slice(-1_000_000);
  });
  let message: string | null | undefined;
  const offExit = termExitChannel.on(id, (m) => (message = m.message));
  let stop = false;
  call.onCancel(() => (stop = true));
  const seconds = a.timeout_seconds ?? 60;
  const until = Date.now() + seconds * 1000;
  while (message === undefined && !stop && Date.now() < until) await sleep(50);
  offData();
  offExit();
  const text = hideText(out.replace(ANSI, "").replace(/\r\n/g, "\n").trimEnd());
  if (message === undefined) {
    await api.termClose(id);
    return `${text}\n\nstopped: it was still running after ${seconds}s`;
  }
  return message ? `${text}\n\nfailed: ${message}` : text || "(no output)";
}

const tabOf = (wanted: string) => find(getState().dock.tabs, wanted, (t) => [t.id, t.title], "tab");

function terminalOf(wanted: string) {
  const tab = tabOf(wanted);
  const t = openTerminals.get(tab.id);
  if (!t) throw new Error(`"${tab.title}" is not a terminal`);
  return { tab, t };
}

function read(t: { term: import("@xterm/xterm").Terminal }, lines: number): string {
  const buffer = t.term.buffer.active;
  const out: string[] = [];
  for (let y = 0; y < buffer.length; y++) {
    const l = buffer.getLine(y);
    if (!l) continue;
    if (l.isWrapped && out.length) out[out.length - 1] += l.translateToString(true);
    else out.push(l.translateToString(true));
  }
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return hideText(out.slice(-lines).join("\n")) || "(empty)";
}

async function quiet(t: { term: import("@xterm/xterm").Terminal }, seconds: number, call: Call) {
  let last = Date.now();
  const off = t.term.onWriteParsed(() => (last = Date.now()));
  const until = Date.now() + seconds * 1000;
  await sleep(Math.min(400, seconds * 1000));
  while (Date.now() < until && Date.now() - last < 800 && !call.cancelled()) await sleep(100);
  off.dispose();
}

const KEYS: Record<string, string> = { enter: "\r", tab: "\t", escape: "\x1b", up: "\x1b[A", down: "\x1b[B", "ctrl-c": "\x03", "ctrl-d": "\x04" };

export const terminalTools: Record<string, Handler> = {
  view_logs: async (a, call) => {
    const c = clusterOf(a.cluster);
    const all = await workload(c.id, a);
    const name = all ? null : await container(c.id, a);
    if (all && a.container) checkContainer(all.o, a.container);
    const opts: LogOptions = { container: name ?? a.container ?? null, tailLines: a.search ? null : (a.lines ?? 200), previous: !!a.previous, timestamps: !!a.timestamps, sinceSeconds: a.since_minutes ? a.since_minutes * 60 : null, follow: false };
    const text = all ? (await api.workloadLogsFetch(c.id, all.w, opts)).split("\n").filter(Boolean) : await logs(c.id, a, opts, call);
    let lines = text.map((l) => l.replace(ANSI, ""));
    if (a.search) lines = lines.filter((l) => l.toLowerCase().includes(a.search.toLowerCase()));
    if (a.search || all) lines = lines.slice(-(a.lines ?? 200));
    return hideText(lines.join("\n")) || `there are no log lines in ${name ? `the container ${name}` : `the pods of ${a.name}`}`;
  },

  save_logs: async (a, call) => {
    const c = clusterOf(a.cluster);
    const path = absolute(a.path);
    const all = await workload(c.id, a);
    if (all && a.container) checkContainer(all.o, a.container);
    const name = all ? null : await container(c.id, a);
    const of = all ? `${all.w.kind} ${all.w.name}` : a.pod;
    await call.confirm(tr(`Salvar os logs de "${of}" neste arquivo?`, `Save the logs of "${of}" to this file?`), [path, tr("Se o arquivo já existir, será substituído.", "If the file already exists, it will be replaced.")], tr("Salvar", "Save"));
    if (all) await api.workloadLogsSave(c.id, all.w, { container: a.container ?? null, tailLines: null, previous: false, timestamps: !!a.timestamps, follow: false }, path);
    else await api.logsSave(c.id, a.namespace, a.pod, { container: name, tailLines: null, previous: !!a.previous, timestamps: !!a.timestamps, follow: false }, path);
    call.done(tr(`Logs de "${of}" salvos em ${path}`, `Logs of "${of}" saved to ${path}`));
    return `saved to ${path}`;
  },

  open_logs: async (a) => {
    const c = clusterOf(a.cluster);
    const all = await workload(c.id, a);
    if (all) openWorkloadLogsOf(c.id, all.ref.kind, all.o);
    else openLogs(c.id, await pod(c.id, a), await container(c.id, a));
    return "opened in the window";
  },

  run_in_pod: async (a, call) => {
    const c = clusterOf(a.cluster);
    const name = await container(c.id, a);
    await call.confirm(tr(`Rodar em "${a.pod}"?`, `Run in "${a.pod}"?`), [a.command, `${contextLabel(c)} · ${a.namespace} · ${name}`], tr("Rodar", "Run"));
    call.done(tr(`Em ${a.pod}: ${hideText(a.command)}`, `In ${a.pod}: ${hideText(a.command)}`));
    return exec(c.id, a, name, call);
  },

  list_tabs: async () => {
    const { tabs, active } = getState().dock;
    return tabs.map((t) => `${t.id} ${t.kind} "${t.title}"${t.kind === "terminal" ? ` ${openTerminals.get(t.id)?.status() ?? ""}` : ""}${t.id === active ? " (active)" : ""}`).join("\n") || "There are no open tabs.";
  },

  open_terminal: async (a, call) => {
    if (a.where === "local") {
      openLocalTerminal(a.cluster || getState().active ? clusterOf(a.cluster) : null);
    } else if (a.where === "pod") {
      if (!a.namespace || !a.pod) throw new Error('a terminal in a pod needs "namespace" and "pod"');
      const c = clusterOf(a.cluster);
      openPodShell(c.id, await pod(c.id, a), await container(c.id, a));
    } else {
      if (!a.node) throw new Error('missing "node"');
      const c = clusterOf(a.cluster);
      await api.get(c.id, RESOURCES.nodes.ref, null, a.node);
      await call.confirm(tr(`Abrir um terminal no nó "${a.node}"?`, `Open a terminal on the node "${a.node}"?`), [contextLabel(c), tr("Cria um pod privilegiado em kube-system, apagado ao fechar o terminal.", "It creates a privileged pod in kube-system, deleted when the terminal is closed.")], tr("Abrir", "Open"));
      openNodeShell(c.id, a.node);
    }
    const tab = getState().dock.tabs.at(-1)!;
    call.done(tr(`Terminal "${tab.title}" aberto`, `Terminal "${tab.title}" opened`));
    const until = Date.now() + 60_000;
    while (Date.now() < until && (openTerminals.get(tab.id)?.status() ?? "opening") === "opening" && !call.cancelled()) await sleep(100);
    const t = openTerminals.get(tab.id);
    if (!t) throw new Error("the terminal did not open");
    await quiet(t, 4, call);
    return `tab ${tab.id} ${t.status()}\n${read(t, 20)}`;
  },

  read_terminal: async (a) => read(terminalOf(a.tab).t, a.lines ?? 60),

  type_in_terminal: async (a, call) => {
    if (!a.text && !a.key) throw new Error('missing "text" or "key"');
    const { tab, t } = terminalOf(a.tab);
    if (t.status() !== "open") throw new Error("this terminal is closed");
    const enter = (a.enter ?? !!a.text) && a.key !== "enter";
    await call.confirm(tr("Digitar isto no terminal?", "Type this in the terminal?"), [tab.title, [a.text, a.key && `<${a.key}>`, enter && "<enter>"].filter(Boolean).join(" ")], tr("Digitar", "Type"));
    await t.write(`${(a.text ?? "").replace(/\r?\n/g, "\r")}${a.key ? KEYS[a.key] : ""}${enter ? "\r" : ""}`);
    call.done(tr(`Digitado em ${tab.title}: ${hideText(a.text ?? a.key)}`, `Typed in ${tab.title}: ${hideText(a.text ?? a.key)}`));
    await quiet(t, a.wait_seconds ?? 10, call);
    return read(t, 60);
  },

  close_tab: async (a, call) => {
    const tab = tabOf(a.tab);
    if (tab.kind !== "logs" && tab.kind !== "files" && (tab.kind !== "terminal" || openTerminals.get(tab.id)?.status() === "open")) {
      await call.confirm(tr(`Fechar "${tab.title}"?`, `Close "${tab.title}"?`), [tab.kind === "terminal" ? tr("O que estiver rodando nele será interrompido.", "Whatever is running in it will be interrupted.") : tr("O que não foi salvo será perdido.", "What was not saved will be lost.")], tr("Fechar", "Close"));
    }
    closeDockTab(tab.id);
    call.done(tr(`"${tab.title}" fechado`, `"${tab.title}" closed`));
    return `closed "${tab.title}"`;
  },

  list_port_forwards: async () => {
    const forwards = await api.pfList();
    setState({ forwards });
    const name = (id: string) => contextLabel(getState().contexts.find((c) => c.id === id));
    return forwards.map((f) => `${f.id} ${f.url} → ${f.kind}/${f.name}:${f.remotePort} in ${f.namespace} (${name(f.context)}), ${f.connections} connection(s)${f.lastError ? `, last error: ${f.lastError}` : ""}`).join("\n") || "There are no port-forwards.";
  },

  start_port_forward: async (a, call) => {
    const c = clusterOf(a.cluster);
    const f = await startForward(c.id, a.namespace, a.kind, a.name, a.port, a.local_port);
    if (!f) throw new Error("the port-forward did not start; the window shows why");
    call.done(`Port-forward ${f.url} → ${a.name}:${a.port}`, async () => {
      const running = (await api.pfList()).some((x) => x.id === f.id);
      if (running) await stopForward(f.id);
      return running;
    });
    return `${f.id} ${f.url} → ${a.kind}/${a.name}:${a.port}`;
  },

  stop_port_forward: async (a, call) => {
    const f = (await api.pfList()).find((x) => x.id === a.id);
    if (!f) throw new Error("port-forward not found; see list_port_forwards");
    await stopForward(f.id);
    call.done(tr(`Port-forward ${f.url} parado`, `Port-forward ${f.url} stopped`), async () => !!(await startForward(f.context, f.namespace, f.kind as "pod" | "service", f.name, f.remotePort, f.localPort)));
    return "stopped";
  },
};

