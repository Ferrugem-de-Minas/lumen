import { beforeEach, expect, it, vi } from "vitest";
import tools from "./tools.json";

// Um cluster de mentira, com o que os comandos do Rust fariam.
const db = vi.hoisted(() => ({ objects: {} as Record<string, any>, settings: {} as any, calls: [] as any[], version: 1 }));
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
      case "res_apply_yaml": return [{ kind: "ConfigMap", name: "x", namespace: "dev", ok: !a.yaml.includes("bad"), message: "nope" }];
      case "app_info": return { version: "1", configDir: "/c", kubeconfigFiles: [] };
      case "helm_list": return [{ name: "web", namespace: "dev", chart: "web-1.0.0", revision: "2", status: "deployed" }];
      case "helm_values": return "replicas: 2\nadminPassword: hunter22\n";
      case "helm_status": return { chart: { metadata: { name: "web" } } };
      case "helm_upgrade_install": return "{}";
    }
  },
}));

const { api } = await import("../api");
const { setState } = await import("../store");
const { handlers } = await import("./handle");
const { diff, hideYaml } = await import("./cluster");
const { DECLINED, history, run, testCall } = await import("./bridge");
const go = (name: string, args: any = {}, call = testCall()) => run(handlers, name, args, call);

beforeEach(async () => {
  db.calls = [];
  db.settings = { kubeconfigPaths: [], ssoProfiles: [], contextSso: {}, requireSsoProfile: null, pinnedContexts: [], contextAlias: {}, contextColor: {}, theme: "dark", nodeShellImage: "alpine", terminalFontSize: 13, logTailLines: 500, helmPath: null };
  db.objects = {
    "Deployment/dev/web": { kind: "Deployment", metadata: { name: "web", namespace: "dev", uid: "u", resourceVersion: "1" }, spec: { replicas: 2, image: "web:1" } },
    "Secret/dev/db": { kind: "Secret", metadata: { name: "db", namespace: "dev", uid: "s", resourceVersion: "1" }, data: { password: btoa("hunter22"), user: btoa("ana") } },
  };
  history.set([]);
  setState({ settings: structuredClone(db.settings), contexts: await api.contexts(), active: "c1", statuses: { c1: { id: "c1", status: "connected", version: "v1.33.1", platform: null, message: null, defaultNamespace: null } } });
});

it("toda ferramenta descrita existe, e todo comando do app tem ferramenta", () => {
  expect(Object.keys(handlers).sort()).toEqual(tools.map((t) => t.name).sort());
  const sources = Object.values(import.meta.glob("./{cluster,helm,resources,settings,terminals}.ts", { query: "?raw", import: "default", eager: true })).join("\n");
  // O resto passa pelas ações das telas, ou é trabalho interno do terminal e das tabelas ao vivo.
  const elsewhere = ["settingsSave", "connect", "disconnect", "namespaces", "watchStart", "watchStop", "termNode", "termLocal", "termWrite", "termResize", "pfStart", "pfStop", "ssoLogin", "contexts"];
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

it("preferências e cluster voltam com desfazer", async () => {
  await go("edit_cluster", { cluster: "prod", nickname: "Produção", pinned: true });
  await go("edit_settings", { theme: "light" });
  expect(db.settings).toMatchObject({ theme: "light", contextAlias: { c1: "Produção" }, pinnedContexts: ["c1"] });
  await go("undo");
  expect(db.settings).toMatchObject({ theme: "dark", contextAlias: {}, pinnedContexts: [] });
});

it("esconde variáveis com nome de segredo e mostra só o que mudou", () => {
  expect(hideYaml("env:\n- name: DB_PASSWORD\n  value: abc123\n- name: PORT\n  value: 80")).toBe("env:\n- name: DB_PASSWORD\n  value: ‹hidden›\n- name: PORT\n  value: 80");
  const a = Array.from({ length: 30 }, (_, i) => `l${i}`);
  const b = a.map((l) => (l === "l5" ? "x5" : l === "l20" ? "x20" : l));
  const d = diff(a.join("\n"), b.join("\n"));
  expect(d.split("\n").filter((l) => /^[-+]/.test(l))).toEqual(["- l5", "+ x5", "- l20", "+ x20"]);
  expect(d).toContain("…");
});
