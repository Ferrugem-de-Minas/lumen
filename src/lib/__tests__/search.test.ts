import { describe, expect, it } from "vitest";
import { parseQuery, searchObjects } from "../search";
import type { KObject } from "../../api/types";

const pod = (name: string, ns: string, extra: { labels?: Record<string, string>; phase?: string; waiting?: string; node?: string; ip?: string; image?: string; owner?: string } = {}): KObject => ({
  metadata: { name, namespace: ns, uid: name, labels: extra.labels, ownerReferences: extra.owner ? [{ kind: "ReplicaSet", name: extra.owner, uid: "o" }] : undefined },
  spec: { nodeName: extra.node ?? "node-a", containers: [{ name: "app", image: extra.image ?? "nginx:1.27" }] },
  status: {
    phase: extra.phase ?? "Running",
    podIP: extra.ip ?? "10.0.0.1",
    containerStatuses: [{ name: "app", ready: !extra.waiting, state: extra.waiting ? { waiting: { reason: extra.waiting } } : { running: {} } }],
  },
});

const pods = [
  pod("web-1", "prod", { labels: { app: "web", tier: "front" }, owner: "web-abc" }),
  pod("web-2", "staging", { labels: { app: "web", tier: "front" }, waiting: "CrashLoopBackOff", node: "node-b" }),
  pod("api-1", "prod", { labels: { app: "api" }, image: "ghcr.io/acme/api:2.0", ip: "10.0.3.7" }),
  pod("worker", "prod", { labels: { app: "worker" }, phase: "Pending", node: "" }),
];
const names = (q: string) => searchObjects(pods, q, "Pod").map((o) => o.metadata.name);

describe("busca nas listas", () => {
  it("vazia mostra tudo", () => {
    expect(names("  ")).toHaveLength(4);
  });
  it("texto livre procura em todos os campos e todos os termos precisam bater", () => {
    expect(names("web")).toEqual(["web-1", "web-2"]);
    expect(names("prod web")).toEqual(["web-1"]);
    expect(names("node-b")).toEqual(["web-2"]);
    expect(names("10.0.3")).toEqual(["api-1"]);
    expect(names("ghcr.io")).toEqual(["api-1"]);
    expect(names("WEB-ABC")).toEqual(["web-1"]);
  });
  it("campo:valor procura só naquele campo", () => {
    expect(names("ns:prod")).toEqual(["web-1", "api-1", "worker"]);
    expect(names("name:prod")).toEqual([]);
    expect(names("status:crashloop")).toEqual(["web-2"]);
    expect(names("status:pending")).toEqual(["worker"]);
    expect(names("image:nginx:1.27")).toEqual(["web-1", "web-2", "worker"]);
    expect(names("owner:replicaset/web")).toEqual(["web-1"]);
  });
  it("labels com = e != como no kubectl", () => {
    expect(names("app=web")).toEqual(["web-1", "web-2"]);
    expect(names("app=we")).toEqual([]);
    expect(names("app!=web")).toEqual(["api-1", "worker"]);
    expect(names("tier=")).toEqual(["web-1", "web-2"]);
  });
  it("menos na frente exclui", () => {
    expect(names("-ns:prod")).toEqual(["web-2"]);
    expect(names("-web")).toEqual(["api-1", "worker"]);
    expect(names("prod -status:running")).toEqual(["worker"]);
  });
  it("aspas e expressão regular", () => {
    expect(names('"web-1"')).toEqual(["web-1"]);
    expect(names("/^(api|worker)/")).toEqual(["api-1", "worker"]);
    expect(names("name:/-\\d$/")).toEqual(["web-1", "web-2", "api-1"]);
    expect(names("/web")).toEqual(["web-1", "web-2"]);
  });
  it("regex inválida vira texto, campo desconhecido vira texto", () => {
    expect(parseQuery("/(/")[0].value).toBe("/(/");
    expect(parseQuery("foo:bar")[0]).toEqual({ field: undefined, negate: false, value: "foo:bar" });
  });
});
