import { beforeEach, expect, it, vi } from "vitest";
import tools from "./tools.json";

// Um cluster de mentira, com o que os comandos do Rust fariam.
const db = vi.hoisted(() => ({ objects: {} as Record<string, any>, settings: {} as any, calls: [] as any[], version: 1, kinds: [] as any[], oldArgo: false }));
vi.hoisted(() => {
  const g = globalThis as any;
  g.window = { addEventListener() {}, removeEventListener() {} };
  g.document = { documentElement: { dataset: {} } };
});
vi.mock("@xterm/xterm", () => ({ Terminal: class {} }));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class {} }));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: async () => {} }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => null, save: async () => null }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => ({ label: "main", listen: async () => () => {} }) }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, a: any) => {
    db.calls.push([cmd, a]);
    const key = `${a?.res?.kind}/${a?.namespace ?? ""}/${a?.name}`;
    const put = (o: any) => (db.objects[key] = { ...o, metadata: { ...o.metadata, resourceVersion: String(++db.version) }, status: { changes: db.version } });
    switch (cmd) {
      case "settings_get": return structuredClone(db.settings);
      case "settings_save": return (db.settings = structuredClone(a.settings));
      case "contexts_list": return [{ id: "c1", name: "prod", alias: db.settings.contextAlias.c1 ?? null, pinned: false, auth: { type: "token" }, ssoProfile: null }];
      case "res_get":
        if (!db.objects[key]) throw { code: "not_found", message: `${key} not found` };
        return structuredClone(db.objects[key]);
      case "res_yaml": return JSON.stringify(db.objects[key], null, 2);
      case "res_replace_yaml": {
        const o = JSON.parse(a.yaml);
        if (o.metadata.resourceVersion && o.metadata.resourceVersion !== db.objects[key].metadata.resourceVersion) throw { code: "conflict", message: "conflict" };
        return structuredClone(put(o));
      }
      case "res_scale": return void (db.objects[key].spec.replicas = a.replicas);
      case "res_delete": return void delete db.objects[key];
      case "res_list": {
        if (a.res.kind === "Ingress") throw { code: "forbidden", message: "forbidden" };
        return structuredClone(Object.values(db.objects).filter((o) => o.kind === a.res.kind && (!a.namespace || o.metadata.namespace === a.namespace)));
      }
      case "res_patch": {
        const merge = (o: any, p: any): any => {
          const out = { ...o };
          for (const [k, v] of Object.entries(p)) if (v === null) delete out[k]; else out[k] = typeof v === "object" && !Array.isArray(v) ? merge(out[k], v) : v;
          return out;
        };
        const { status, ...rest } = merge(db.objects[key], a.patch);
        // What a CRD does with a field that it doesn't know.
        if (db.oldArgo) delete rest.spec?.syncPolicy?.automated?.enabled;
        return structuredClone((db.objects[key] = { ...rest, status, metadata: { ...rest.metadata, resourceVersion: String(++db.version) } }));
      }
      case "cluster_api_resources": return db.kinds;
      case "metrics_pods": return { "dev/web-1": { cpu: 0.5, memory: 1024 ** 3 } };
      case "res_apply_yaml": {
        const r = { kind: "ConfigMap", name: "x", namespace: "dev", ok: !a.yaml.includes("bad"), message: "nope" };
        return a.dryRun ? [{ ...r, doc: a.yaml, before: "data:\n  a: 1\n", after: a.yaml }] : [r];
      }
      case "workload_logs_fetch": return "web-1/app one\nweb-2/app two\nweb-1/app three\n";
      case "files_list":
        if (a.target.container === "slim" && !a.target.helper) throw { code: "no_shell", message: "no shell" };
        return { path: a.target.path, entries: [{ name: "app.log", kind: "file", size: 12, modified: 0, mode: "rw-r--r--", owner: "root:root", link: null }] };
      case "files_add_helper": return "lumen-files-1";
      case "metrics_check": return 1;
      case "metrics_history": return [{ name: "web-1", samples: [{ t: 0, cpu: 0.1, memory: 1024 ** 2 }, { t: 60_000, cpu: 0.3, memory: 3 * 1024 ** 2 }] }];
      case "helm_manifest": return `kind: Secret\ndata:\n  key: ${a.revision === 1 ? "b2xk" : "bmV3"}\n  same: eHl6\n---\nkind: Deployment\nreplicas: ${a.revision ?? 2}\n`;
      case "helm_history": return [{ revision: 1, chart: "web-0.9.0", description: "Install" }, { revision: 2, chart: "web-1.0.0", description: "Upgrade" }];
      case "app_info": return { version: "1", configDir: "/c", kubeconfigFiles: [] };
      case "helm_list": return [{ name: "web", namespace: "dev", chart: "web-1.0.0", revision: "2", status: "deployed" }];
      case "helm_values": return "replicas: 2\nadminPassword: hunter22\n";
      case "helm_status": return { chart: { metadata: { name: "web" } } };
      case "helm_upgrade_install": return "{}";
    }
  },
}));

const { api } = await import("../api");
const { setState } = await import("../state/store");
const { handlers } = await import("./handle");
const { diff, hideYaml } = await import("./cluster");
const { applyPreview } = await import("./preview");
const { DECLINED, history, run, testCall } = await import("./bridge");
const go = (name: string, args: any = {}, call = testCall()) => run(handlers, name, args, call);

beforeEach(async () => {
  db.calls = [];
  db.settings = { kubeconfigPaths: [], ssoProfiles: [], contextSso: {}, requireSsoProfile: null, pinnedContexts: [], contextAlias: {}, contextColor: {}, theme: "dark", nodeShellImage: "alpine", terminalFontSize: 13, logTailLines: 500, helmPath: null, watchedPods: {}, closeToTray: true, hiddenColumns: {}, contextSsh: {}, promptLogin: [], contextMetrics: {}, contextPrices: {}, debugImage: "busybox" };
  db.objects = {
    "Deployment/dev/web": { kind: "Deployment", metadata: { name: "web", namespace: "dev", uid: "u", resourceVersion: "1" }, spec: { replicas: 2, image: "web:1" } },
    "Secret/dev/db": { kind: "Secret", metadata: { name: "db", namespace: "dev", uid: "s", resourceVersion: "1" }, data: { password: btoa("hunter22"), user: btoa("ana") } },
  };
  db.kinds = [];
  db.oldArgo = false;
  history.set([]);
  setState({ apiResources: {}, settings: structuredClone(db.settings), contexts: await api.contexts(), active: "c1", statuses: { c1: { id: "c1", status: "connected", version: "v1.33.1", platform: null, message: null, defaultNamespace: null } } });
});

it("toda ferramenta descrita existe, e todo comando do app tem ferramenta", () => {
  expect(Object.keys(handlers).sort()).toEqual(tools.map((t) => t.name).sort());
  const sources = Object.values(import.meta.glob("./{cluster,files,gitops,helm,resources,settings,terminals}.ts", { query: "?raw", import: "default", eager: true })).join("\n");
  // O resto passa pelas ações das telas, ou é trabalho interno do terminal e das tabelas ao vivo.
  const elsewhere = ["workloadLogsStart", "filesDownload", "filesUpload", "settingsSave", "connect", "disconnect", "namespaces", "watchStart", "watchStop", "termNode", "termLocal", "termWrite", "termResize", "pfStart", "pfStop", "ssoLogin", "contexts"];
  expect(Object.keys(api).filter((m) => !new RegExp(`api\\.${m}\\b`).test(sources) && !elsewhere.includes(m))).toEqual([]);
});

it("edita por trechos, mostra a diferença e desfaz mesmo com o status mudando", async () => {
  const call = testCall();
  await go("edit_resource", { kind: "deploy", namespace: "dev", name: "web", changes: [{ old_text: "web:1", new_text: "web:2" }] }, call);
  expect(call.asked[0]).toMatch(/-.*web:1[\s\S]*\+.*web:2/);
  expect(db.objects["Deployment/dev/web"].spec.image).toBe("web:2");
  db.objects["Deployment/dev/web"].metadata.resourceVersion = "999";
  db.objects["Deployment/dev/web"].status = { ready: 1 };
  await go("undo");
  expect(db.objects["Deployment/dev/web"].spec.image).toBe("web:1");
});

it("o status mudar durante a confirmação não atrapalha; outra edição, sim", async () => {
  const web = "Deployment/dev/web";
  const during = (f: () => void) => testCall(() => (f(), {}));
  const edit = { kind: "deploy", namespace: "dev", name: "web", changes: [{ old_text: "web:1", new_text: "web:2" }] };
  await go("edit_resource", edit, during(() => void (db.objects[web].metadata.resourceVersion = "7")));
  expect(db.objects[web].spec.image).toBe("web:2");
  const again = { ...edit, changes: [{ old_text: "web:2", new_text: "web:3" }] };
  await expect(go("edit_resource", again, during(() => void (db.objects[web].spec.replicas = 8)))).rejects.toThrow("someone else changed");
});

it("desfazer não passa por cima de uma mudança de outra pessoa", async () => {
  await go("scale", { kind: "Deployment", namespace: "dev", name: "web", replicas: 5 });
  db.objects["Deployment/dev/web"].spec.replicas = 9;
  expect(await go("undo")).toContain("left as they are");
  expect(db.objects["Deployment/dev/web"].spec.replicas).toBe(9);
});

it("Secrets: valores escondidos, e os novos vêm da janela", async () => {
  const text = await go("view_resource", { kind: "secret", namespace: "dev", name: "db" });
  expect(text).toContain("password");
  expect(text).not.toContain(btoa("hunter22"));
  await expect(go("edit_resource", { kind: "secret", namespace: "dev", name: "db", yaml: "{}" })).rejects.toThrow("set_secret_values");
  const call = testCall(({ fields }) => Object.fromEntries(fields.map((f) => [f.key, "nova é"])));
  const reply = await go("set_secret_values", { namespace: "dev", name: "db", keys: ["password"] }, call);
  expect(new TextDecoder().decode(Uint8Array.from(atob(db.objects["Secret/dev/db"].data.password), (c) => c.charCodeAt(0)))).toBe("nova é");
  expect(db.objects["Secret/dev/db"].data.user).toBe(btoa("ana"));
  expect(reply).not.toContain("nova é");
});

it("excluir depende da pessoa e confere o nome antes de perguntar", async () => {
  await expect(go("delete_resources", { kind: "deploy", namespace: "dev", names: ["web"] }, testCall(() => null))).rejects.toThrow(DECLINED);
  expect(db.objects["Deployment/dev/web"]).toBeDefined();
  const call = testCall();
  await expect(go("delete_resources", { kind: "deploy", namespace: "dev", names: ["wbe"] }, call)).rejects.toThrow("not found");
  expect(call.asked).toEqual([]);
  await expect(go("scale", { kind: "deploy", name: "web", replicas: 1 })).rejects.toThrow('missing "namespace"');
});

it("helm muda só o trecho pedido e mantém o segredo de verdade", async () => {
  expect(await go("view_release", { namespace: "dev", release: "web" })).not.toContain("hunter22");
  await go("install_chart", { namespace: "dev", release: "web", value_changes: [{ old_text: "replicas: 2", new_text: "replicas: 3" }] });
  expect(db.calls.find(([c]) => c === "helm_upgrade_install")[1].values).toBe("replicas: 3\nadminPassword: hunter22\n");
  await expect(go("install_chart", { namespace: "dev", release: "web", values: "adminPassword: ‹hidden›" })).rejects.toThrow("value_changes");
});

it("falha ao aplicar vira erro com o motivo", async () => {
  await expect(go("apply_yaml", { yaml: "bad" })).rejects.toThrow("failed: nope");
});

it("aplicar mostra só o que muda, e não pergunta quando nada muda", async () => {
  const call = testCall();
  await go("apply_yaml", { yaml: "data:\n  a: 2\n" }, call);
  expect(call.asked[0]).toContain("- ");
  expect(call.asked[0]).toContain("  a: 2");
  const same = testCall();
  expect(await go("apply_yaml", { yaml: "data:\n  a: 1\n" }, same)).toContain("nothing changed");
  expect(same.asked).toEqual([]);
});

it("excluir avisa o que vai junto, pela cadeia de donos", async () => {
  const add = (kind: string, name: string, uid: string, ...owners: string[]) =>
    (db.objects[`${kind}/dev/${name}`] = { kind, metadata: { name, namespace: "dev", uid, resourceVersion: "1", ownerReferences: owners.map((o) => ({ uid: o })) } });
  add("Pod", "web-a-1", "p1", "rs");
  add("ReplicaSet", "web-a", "rs", "u");
  add("Pod", "other", "p2", "x");
  add("ConfigMap", "shared", "cm", "u", "x");
  const call = testCall();
  await go("delete_resources", { kind: "deploy", namespace: "dev", names: ["web"] }, call);
  expect(call.asked[0]).toContain("ReplicaSet (1): web-a\n");
  expect(call.asked[0]).toContain("Pod (1): web-a-1");
  expect(call.asked[0]).not.toMatch(/other|shared/);
  expect(call.asked[0]).toMatch(/: Ingress$/m);
});

it("voltar uma release mostra a diferença, sem os valores dos Secrets", async () => {
  const call = testCall();
  await go("rollback_release", { namespace: "dev", release: "web", revision: 1 }, call);
  expect(call.asked[0]).toContain("- replicas: 2\n+ replicas: 1");
  expect(call.asked[0]).toContain("-   key: ‹hidden› #1\n+   key: ‹hidden› #3");
  expect(call.asked[0]).not.toMatch(/b2xk|bmV3|eHl6/);
});

it("o valor novo de um Secret aparece, o antigo não", () => {
  const doc = (v: string) => `kind: Secret\ndata:\n  a: ${v}\n  b: |\n    linha\n    outra\ntype: Opaque\n`;
  const [text] = applyPreview([{ kind: "Secret", name: "s", namespace: "dev", ok: true, message: null, before: doc("velho"), after: doc("novo") }]);
  expect(text).toContain("-   a: ‹hidden› #1\n+   a: novo");
  expect(text).not.toMatch(/velho|linha/);
});

it("preferências e cluster voltam com desfazer", async () => {
  await go("edit_cluster", { cluster: "prod", nickname: "Produção", pinned: true });
  await go("edit_settings", { theme: "light" });
  expect(db.settings).toMatchObject({ theme: "light", contextAlias: { c1: "Produção" }, pinnedContexts: ["c1"] });
  await go("undo");
  expect(db.settings).toMatchObject({ theme: "dark", contextAlias: {}, pinnedContexts: [] });
});

it("liga e desliga o fechar para a bandeja, e desfaz", async () => {
  expect(await go("view_settings")).toContain(`"close_to_tray": true`);
  expect(await go("edit_settings", { close_to_tray: false })).toContain(`"close_to_tray": false`);
  expect(db.settings.closeToTray).toBe(false);
  await go("undo");
  expect(db.settings.closeToTray).toBe(true);
});

it("esconde e mostra colunas das listas, valida as chaves e desfaz", async () => {
  expect(await go("edit_settings", { hidden_columns: { pods: ["node", "qos"] } })).toContain(`"node"`);
  expect(db.settings.hiddenColumns).toEqual({ pods: ["node", "qos"] });
  await expect(go("edit_settings", { hidden_columns: { pods: ["cor"] } })).rejects.toThrow(/its columns are: namespace/);
  await expect(go("edit_settings", { hidden_columns: { potatoes: [] } })).rejects.toThrow(/unknown list/);
  await go("undo");
  expect(db.settings.hiddenColumns).toEqual({});
});

it("esconde variáveis com nome de segredo e mostra só o que mudou", () => {
  expect(hideYaml("env:\n- name: DB_PASSWORD\n  value: abc123\n- name: PORT\n  value: 80")).toBe("env:\n- name: DB_PASSWORD\n  value: ‹hidden›\n- name: PORT\n  value: 80");
  const a = Array.from({ length: 30 }, (_, i) => `l${i}`);
  const b = a.map((l) => (l === "l5" ? "x5" : l === "l20" ? "x20" : l));
  const d = diff(a.join("\n"), b.join("\n"));
  expect(d.split("\n").filter((l) => /^[-+]/.test(l))).toEqual(["- l5", "+ x5", "- l20", "+ x20"]);
  expect(d).toContain("…");
});

it("monitor de pods: escolhe pelo terminal, mostra o painel e volta com desfazer", async () => {
  db.objects["Pod/dev/web-1a-x"] = { kind: "Pod", metadata: { name: "web-1a-x", namespace: "dev", uid: "p", labels: { "pod-template-hash": "1a" }, ownerReferences: [{ kind: "ReplicaSet", name: "web-1a", uid: "rs" }] }, spec: { containers: [{ name: "c" }] }, status: { phase: "Running", containerStatuses: [{ name: "c", ready: true, restartCount: 4, state: { running: {} } }] } };
  await expect(go("watch_pods", { add: [{ kind: "Deployment", namespace: "dev", name: "wbe" }] })).rejects.toThrow("not found");
  expect(await go("view_pod_monitor")).toContain("empty");
  await go("watch_pods", { add: [{ kind: "Deployment", namespace: "dev", name: "web" }] });
  expect(db.settings.watchedPods).toEqual({ c1: ["Deployment/dev/web"] });
  const board = await go("view_pod_monitor");
  expect(board).toContain("dev/web-1a-x Running ready 1/1 restarts 4");
  expect(board).toContain("No alerts");
  expect(board).not.toContain("samples");
  // The history the charts collected comes summed up, for the minutes asked.
  const now = Date.now();
  setState({ usageHistory: { c1: { "dev/web-1a-x": [
    { t: now - 40 * 60_000, cpu: 9, memory: 1 },
    { t: now - 60_000, cpu: 0.1, memory: 100 * 1024 ** 2 },
    { t: now - 30_000, cpu: 0.3, memory: 300 * 1024 ** 2 },
  ] } } });
  expect(await go("view_pod_monitor", { minutes: 5 })).toContain("last 5 min (2 samples): cpu min 100m avg 200m max 300m, memory min 100.0 MiB avg 200.0 MiB max 300.0 MiB");
  await go("undo");
  expect(db.settings.watchedPods).toEqual({});
});

it("reads the logs of every pod of a workload", async () => {
  expect(await go("view_logs", { namespace: "dev", kind: "deploy", name: "web", lines: 2 })).toBe("web-2/app two\nweb-1/app three");
  await expect(go("view_logs", { namespace: "dev", kind: "svc", name: "web" })).rejects.toThrow("must be one of");
  await expect(go("view_logs", { namespace: "dev" })).rejects.toThrow('missing "pod"');
});

it("restarts several workloads after one confirmation, and only if all exist", async () => {
  db.objects["Deployment/dev/api"] = { kind: "Deployment", metadata: { name: "api", namespace: "dev", uid: "a" }, spec: {} };
  const call = testCall();
  await go("restart_rollout", { kind: "deploy", namespace: "dev", names: ["web", "api"] }, call);
  expect(call.asked).toHaveLength(1);
  expect(db.calls.filter(([c]) => c === "res_restart").map(([, a]) => a.name)).toEqual(["web", "api"]);
  await expect(go("restart_rollout", { kind: "deploy", namespace: "dev", names: ["web", "nope"] })).rejects.toThrow("not found");
  expect(db.calls.filter(([c]) => c === "res_restart")).toHaveLength(2);
});

it("asks before adding a temporary container to see files", async () => {
  db.objects["Pod/dev/p"] = { kind: "Pod", metadata: { name: "p", namespace: "dev", uid: "p1" }, spec: { containers: [{ name: "app" }, { name: "slim" }] } };
  const free = testCall();
  expect(await go("list_pod_files", { namespace: "dev", pod: "p", path: "/var" }, free)).toContain("-rw-r--r-- root:root 12");
  expect(free.asked).toEqual([]);
  await expect(go("list_pod_files", { namespace: "dev", pod: "p", container: "slim" }, testCall(() => null))).rejects.toThrow(DECLINED);
  expect(db.calls.some(([c]) => c === "files_add_helper")).toBe(false);
  await go("list_pod_files", { namespace: "dev", pod: "p", container: "slim" });
  expect(db.calls.filter(([c]) => c === "files_add_helper")).toHaveLength(1);
  await expect(go("copy_from_pod", { namespace: "dev", pod: "p", path: "/var/app.log", to: "x" })).rejects.toThrow("absolute");
});

it("sets the SSH server and the Prometheus, with the secret typed in the window", async () => {
  const typed = await go("edit_cluster", { cluster: "prod", ssh_server: { server: "ops@bastion" }, prometheus: { url: "https://m.example.com", user: "u", type_password: true, headers: { "X-Scope-OrgID": "team" } } }, testCall(() => ({ value: "s3cret" })));
  expect(db.settings.contextSsh.c1).toEqual({ host: "ops@bastion", port: null, identityFile: null });
  expect(db.settings.contextMetrics.c1).toMatchObject({ url: "https://m.example.com", password: "s3cret" });
  expect(typed).not.toContain("s3cret");
  expect(typed).toContain("team");
  // The password of one server never goes to another.
  await go("edit_cluster", { cluster: "prod", prometheus: { url: "https://other.example.com" } });
  expect(db.settings.contextMetrics.c1.password).toBeNull();
  await go("edit_cluster", { cluster: "prod", ssh_server: { server: "" }, prometheus: { url: "" } });
  expect([db.settings.contextSsh, db.settings.contextMetrics]).toEqual([{}, {}]);
});

it("sums up the usage history", async () => {
  expect(await go("usage_history", { of: "workload", namespace: "dev", kind: "Deployment", name: "web" })).toContain("web-1: cpu avg 200m max 300m now 300m; memory avg 2.0 MiB max 3.0 MiB");
  await expect(go("usage_history", { of: "node" })).rejects.toThrow('missing "name"');
});

const crd = (group: string, kind: string) => ({ group, version: "v1", kind, plural: `${kind.toLowerCase()}s`, namespaced: true, verbs: ["list"] });
const put = (o: any) => (db.objects[`${o.kind}/${o.metadata.namespace}/${o.metadata.name}`] = o);

it("suspends a CronJob without touching the rest of it", async () => {
  put({ kind: "CronJob", metadata: { name: "backup", namespace: "dev", uid: "c" }, spec: { schedule: "0 3 * * *" } });
  await go("suspend_cronjob", { namespace: "dev", name: "backup", suspend: true });
  expect(db.objects["CronJob/dev/backup"].spec).toEqual({ schedule: "0 3 * * *", suspend: true });
  await go("undo");
  expect(db.objects["CronJob/dev/backup"].spec.suspend).toBe(false);
});

it("follows and syncs Argo CD", async () => {
  expect(await go("list_gitops")).toContain("neither");
  db.kinds = [crd("argoproj.io", "Application")];
  setState({ apiResources: {} });
  put({ kind: "Application", metadata: { name: "shop", namespace: "argocd", uid: "a" }, spec: { source: { repoURL: "https://bot:hunter22@git.example.com/shop", path: "k8s" }, syncPolicy: { automated: { prune: true } } }, status: { sync: { status: "OutOfSync" }, health: { status: "Healthy" }, resources: [{ kind: "ConfigMap", namespace: "shop", name: "old", requiresPruning: true }] } });
  const list = await go("list_gitops", { only_problems: true });
  expect(list).toContain("Application argocd/shop Healthy; OutOfSync");
  expect(list).not.toContain("hunter22");
  const on = { kind: "Application", namespace: "argocd", name: "shop" };
  const call = testCall();
  expect(await go("sync_gitops", on)).toContain('without "prune"');
  expect(db.objects["Application/argocd/shop"].operation.sync).toEqual({});
  await expect(go("sync_gitops", on)).rejects.toThrow("andamento");
  delete db.objects["Application/argocd/shop"].operation;
  await go("sync_gitops", { ...on, prune: true }, call);
  expect(call.asked[0]).toContain("ConfigMap shop/old");
  expect(call.asked[0]).not.toContain("hunter22");
  expect(db.objects["Application/argocd/shop"].operation.sync).toEqual({ prune: true });
  await go("pause_gitops", { ...on, pause: true });
  expect(db.objects["Application/argocd/shop"].spec.syncPolicy.automated).toEqual({ prune: true, enabled: false });
  await go("undo");
  expect(db.objects["Application/argocd/shop"].spec.syncPolicy.automated).toEqual({ prune: true });
  db.oldArgo = true;
  await expect(go("pause_gitops", { ...on, pause: true })).rejects.toThrow("versão do Argo CD");
  await expect(go("sync_gitops", { kind: "deploy", namespace: "dev", name: "web" })).rejects.toThrow("not of Argo CD or Flux");
});

it("asks Flux to look at the source too", async () => {
  db.kinds = [crd("kustomize.toolkit.fluxcd.io", "Kustomization"), crd("source.toolkit.fluxcd.io", "GitRepository")];
  put({ kind: "GitRepository", metadata: { name: "repo", namespace: "flux-system", uid: "g" }, spec: { url: "https://git.example.com/x" } });
  put({ kind: "Kustomization", metadata: { name: "apps", namespace: "flux-system", uid: "k" }, spec: { sourceRef: { kind: "GitRepository", name: "repo" } } });
  const on = { kind: "Kustomization", namespace: "flux-system", name: "apps" };
  await go("list_gitops");
  await go("sync_gitops", on);
  for (const k of ["Kustomization/flux-system/apps", "GitRepository/flux-system/repo"]) expect(db.objects[k].metadata.annotations["reconcile.fluxcd.io/requestedAt"]).toBeTruthy();
  await go("pause_gitops", { ...on, pause: true });
  await expect(go("sync_gitops", on)).rejects.toThrow("suspenso");
});

it("estimates the costs with the prices of the cluster", async () => {
  put({ kind: "Pod", metadata: { name: "web-1", namespace: "dev", uid: "p" }, spec: { nodeName: "n", containers: [{ resources: { requests: { cpu: "2", memory: "1Gi" } } }] }, status: { phase: "Running" } });
  put({ kind: "Node", metadata: { name: "n", uid: "n" }, status: { capacity: { cpu: "4", memory: "8Gi" } } });
  expect(await go("view_costs")).toContain("examples");
  await expect(go("set_cost_prices", { currency: "BRL" })).rejects.toThrow("three prices");
  await go("set_cost_prices", { currency: "BRL", core: 100, memory_gib: 10, disk_gib: 1 });
  const text = (await go("view_costs", { by: "workload" })).replace(/\u00a0/g, " ");
  expect(text).toContain("Nodes: R$ 480, of which R$ 270 nobody");
  expect(text).toContain("Pod dev/web-1: R$ 210, not used now R$ 150; 1 pod(s), cpu 500m used of 2 reserved");
  await go("undo");
  expect(db.settings.contextPrices).toEqual({});
});
