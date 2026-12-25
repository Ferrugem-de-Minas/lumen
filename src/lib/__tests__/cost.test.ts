import { expect, it } from "vitest";
import { checkPrices, costs, podRequests, workloadOf } from "../cost";
import type { KObject } from "../../api/types";

const prices = { currency: "USD", cpu: 10, memory: 2, storage: 0.1 };
const req = (cpu?: string, memory?: string, more = {}) => ({ name: "c", resources: { requests: { cpu, memory } }, ...more });
const pod = (name: string, containers: any[], more: { spec?: any; owner?: [string, string]; hash?: string; phase?: string; ns?: string } = {}): KObject => ({
  metadata: { name, namespace: more.ns ?? "dev", uid: name, labels: more.hash ? { "pod-template-hash": more.hash } : undefined, ownerReferences: more.owner && [{ kind: more.owner[0], name: more.owner[1], uid: "o", controller: true }] },
  spec: { nodeName: "n1", containers, ...more.spec },
  status: { phase: more.phase ?? "Running" },
});
const claim = (name: string, storage: string): KObject => ({ metadata: { name, namespace: "dev", uid: name }, status: { phase: "Bound", capacity: { storage } } });
const none = { nodes: null, usage: null, claims: null };

it("reserves what the scheduler reserves", () => {
  expect(podRequests(pod("p", [req("500m", "1Gi"), req("1", "1Gi")]))).toEqual({ cpu: 1.5, memory: 2 * 1024 ** 3 });
  expect(podRequests(pod("p", [req("1")], { spec: { initContainers: [req("3")] } })).cpu).toBe(3);
  // The sidecar stays, and the init container runs next to it.
  expect(podRequests(pod("p", [req("1")], { spec: { initContainers: [req("1", undefined, { restartPolicy: "Always" }), req("2")] } })).cpu).toBe(3);
  expect(podRequests(pod("p", [req("1")], { spec: { resources: { requests: { cpu: "4" } }, overhead: { cpu: "250m" } } })).cpu).toBe(4.25);
});

it("finds who created the pod", () => {
  expect(workloadOf(pod("web-1a-x", [], { owner: ["ReplicaSet", "web-1a"], hash: "1a" }))).toEqual({ kind: "Deployment", name: "web" });
  expect(workloadOf(pod("b", [], { owner: ["Job", "backup-29112345"] }))).toEqual({ kind: "CronJob", name: "backup" });
  expect(workloadOf(pod("b", [], { owner: ["Job", "migrate-2"] }))).toEqual({ kind: "Job", name: "migrate-2" });
  expect(workloadOf(pod("solo", []))).toEqual({ kind: "Pod", name: "solo" });
});

it("adds what is reserved, what goes over it, the disks and the idle nodes", () => {
  const pods = [
    pod("a", [req("1", "1Gi")]),
    pod("b", [req("1")], { ns: "prod" }),
    pod("new", [req("1")]),
    pod("done", [req("8")], { phase: "Succeeded" }),
    { ...pod("waiting", [req("8")]), spec: { containers: [req("8")] } },
    pod("db", [], { spec: { volumes: [{ name: "v", persistentVolumeClaim: { claimName: "used" } }] } }),
  ];
  const usage = { "dev/a": { cpu: 0.25, memory: 2 * 1024 ** 3 }, "prod/b": { cpu: 3, memory: 0 }, "dev/db": { cpu: 0, memory: 0 } };
  const node = { metadata: { name: "n1", uid: "n" }, status: { capacity: { cpu: "8", memory: "10Gi" } } };
  const c = costs({ pods, usage, nodes: [node], claims: [claim("used", "100Gi"), claim("left", "50Gi")] }, prices, "namespace");
  const [dev, prod] = c.rows;
  // a: 1 core and the 2 GiB it uses; new: 1 core; disks: 150 GiB.
  expect(dev).toMatchObject({ name: "dev", pods: 3, cost: 10 + 4 + 10 + 15 });
  // 0.75 core of "a" and the disk nobody mounts. "new" has no usage yet.
  expect(dev.waste).toBeCloseTo(7.5 + 5);
  expect(prod).toMatchObject({ name: "prod", waste: 0 });
  expect(prod.cost).toBe(30);
  expect(c.nodes).toBe(100);
  expect(c.idle).toBe(100 - 24 - 30);
  expect(costs({ ...none, pods }, prices, "workload").rows.map((r) => r.name)).toEqual(["a", "new", "b", "db"]);
});

it("without metrics or nodes, it doesn't make up a number", () => {
  const c = costs({ ...none, pods: [pod("a", [req("1")])] }, prices, "namespace");
  expect([c.waste, c.nodes, c.idle, c.rows[0].used]).toEqual([null, null, null, null]);
});

it("checks the prices", () => {
  expect(checkPrices({ ...prices, currency: " brl" }).currency).toBe("BRL");
  expect(() => checkPrices({ ...prices, currency: "R$" })).toThrow();
  expect(() => checkPrices({ ...prices, cpu: NaN })).toThrow();
  expect(() => checkPrices({ ...prices, memory: -1 })).toThrow();
});
