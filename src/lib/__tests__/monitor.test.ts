import { describe, expect, it } from "vitest";
import { alertText, diffPods, entriesOf, entryKey, eventAlerts, monitoredClusters, parseEntry, podMatches, podResources, QUIET_MS, snapshot, type WatchEntry } from "../monitor";
import type { KObject } from "../../api/types";

const pod = (name: string, opts: { owner?: { kind: string; name: string }; hash?: string; status?: any; limits?: any; ns?: string } = {}): KObject => ({
  metadata: {
    name,
    namespace: opts.ns ?? "dev",
    uid: name,
    labels: opts.hash ? { "pod-template-hash": opts.hash } : {},
    ownerReferences: opts.owner ? [{ ...opts.owner, uid: "o" }] : [],
  },
  spec: { containers: [{ name: "c", resources: { limits: opts.limits } }] },
  status: opts.status ?? { phase: "Running", containerStatuses: [{ name: "c", ready: true, restartCount: 0, state: { running: {} } }] },
});

const running = (restarts = 0, ready = true, lastState?: any) => ({ phase: "Running", containerStatuses: [{ name: "c", ready, restartCount: restarts, state: { running: {} }, lastState }] });
const crashing = { phase: "Running", containerStatuses: [{ name: "c", ready: false, restartCount: 3, state: { waiting: { reason: "CrashLoopBackOff" } }, lastState: { terminated: { reason: "OOMKilled", exitCode: 137, finishedAt: "2026-12-01T00:00:00Z" } } }] };

describe("o que está sendo monitorado", () => {
  it("guarda e lê as entradas, ignorando as inválidas", () => {
    const e: WatchEntry = { kind: "Deployment", namespace: "dev", name: "web" };
    expect(parseEntry(entryKey(e))).toEqual(e);
    expect(entriesOf(["Deployment/dev/web", "Secret/dev/x", "Pod/dev", "lixo"])).toEqual([e]);
  });

  it("um Deployment pega os pods do ReplicaSet dele, e não de outro com nome parecido", () => {
    const dep: WatchEntry = { kind: "Deployment", namespace: "dev", name: "web" };
    expect(podMatches(pod("web-7d9f-abcde", { owner: { kind: "ReplicaSet", name: "web-7d9f" }, hash: "7d9f" }), dep)).toBe(true);
    expect(podMatches(pod("web-api-5c-xyz", { owner: { kind: "ReplicaSet", name: "web-api-5c" }, hash: "5c" }), dep)).toBe(false);
    expect(podMatches(pod("web-7d9f-abcde", { owner: { kind: "ReplicaSet", name: "web-7d9f" }, hash: "7d9f", ns: "prod" }), dep)).toBe(false);
  });

  it("StatefulSet e DaemonSet pelo dono direto; pod pelo nome", () => {
    expect(podMatches(pod("db-0", { owner: { kind: "StatefulSet", name: "db" } }), { kind: "StatefulSet", namespace: "dev", name: "db" })).toBe(true);
    expect(podMatches(pod("agent-x", { owner: { kind: "DaemonSet", name: "agent" } }), { kind: "StatefulSet", namespace: "dev", name: "agent" })).toBe(false);
    expect(podMatches(pod("solo"), { kind: "Pod", namespace: "dev", name: "solo" })).toBe(true);
  });

  it("limite só conta quando todo container tem um", () => {
    const p = pod("p", { limits: { memory: "100Mi", cpu: "500m" } });
    expect(podResources(p)).toMatchObject({ memLimit: 100 * 1024 ** 2, cpuLimit: 0.5 });
    p.spec.containers.push({ name: "side" });
    expect(podResources(p)).toMatchObject({ memLimit: 0, cpuLimit: 0 });
  });
});

describe("quando avisar", () => {
  const look = (prev: Map<string, any>, pods: KObject[], usage: Record<string, any> = {}) => diffPods(prev, pods.map((p) => snapshot(p, usage[`dev/${p.metadata.name}`])));

  it("a primeira olhada não avisa; quebrar avisa uma vez, com o motivo", () => {
    const first = look(new Map(), [pod("a")]);
    const broke = look(first.snaps, [pod("a", { status: crashing })]);
    expect(broke.alerts).toEqual([expect.objectContaining({ tone: "bad", what: "broken", status: "CrashLoopBackOff", reason: "OOMKilled" })]);
    expect(alertText(broke.alerts[0]).en).toBe("CrashLoopBackOff (OOMKilled)");
    expect(look(broke.snaps, [pod("a", { status: crashing })]).alerts).toEqual([]);
  });

  it("reinício, perda de prontidão e recuperação", () => {
    const s0 = look(new Map(), [pod("a")]).snaps;
    const r = look(s0, [pod("a", { status: running(2, true, { terminated: { reason: "Error", exitCode: 1 } }) })]);
    expect(r.alerts[0]).toMatchObject({ what: "restarted", count: 2, reason: "Error" });
    expect(alertText(r.alerts[0])).toEqual({ pt: "reiniciou 2 vezes: Error", en: "restarted 2 times: Error" });
    expect(look(r.snaps, [pod("a", { status: running(2, false) })]).alerts[0]).toMatchObject({ what: "not_ready", tone: "warn" });
    const bad = look(new Map([["dev/a", { ...s0.get("dev/a")!, tone: "bad" }]]), [pod("a")]);
    expect(bad.alerts[0]).toMatchObject({ what: "recovered", tone: "ok" });
  });

  it("um pod novo só avisa se já chega quebrado", () => {
    const s0 = look(new Map(), [pod("a")]).snaps;
    expect(look(s0, [pod("a"), pod("b")]).alerts).toEqual([]);
    expect(look(s0, [pod("a"), pod("c", { status: crashing })]).alerts).toHaveLength(1);
  });

  it("memória perto do limite avisa ao cruzar a linha, e não de novo enquanto continua alta", () => {
    const p = pod("a", { limits: { memory: "100" } });
    let s = look(new Map(), [p], { "dev/a": { cpu: 0, memory: 50 } }).snaps;
    let r = look(s, [p], { "dev/a": { cpu: 0, memory: 95 } });
    expect(r.alerts[0]).toMatchObject({ what: "memory", count: 95 });
    s = r.snaps;
    r = look(s, [p], { "dev/a": { cpu: 0, memory: 85 } });
    expect(r.alerts).toEqual([]);
    r = look(r.snaps, [p], { "dev/a": { cpu: 0, memory: 97 } });
    expect(r.alerts).toEqual([]);
    r = look(look(r.snaps, [p], { "dev/a": { cpu: 0, memory: 40 } }).snaps, [p], { "dev/a": { cpu: 0, memory: 92 } });
    expect(r.alerts).toHaveLength(1);
  });

  it("eventos de aviso: só dos pods monitorados, depois do início, sem repetir o mesmo motivo em seguida", () => {
    const at = (min: number) => new Date(Date.UTC(2026, 11, 20, 12, min)).toISOString();
    const ev = (uid: string, name: string, reason: string, min: number, count = 1, type = "Warning"): KObject => ({
      metadata: { uid, namespace: "dev", name: uid }, type, reason, message: "boom", count, lastTimestamp: at(min), involvedObject: { kind: "Pod", name, namespace: "dev" },
    });
    const since = new Date(at(10)).getTime();
    const seen = new Set<string>();
    const recent = new Map<string, number>();
    const pods = new Set(["dev/a"]);
    const first = eventAlerts([ev("1", "a", "Unhealthy", 5), ev("2", "a", "Unhealthy", 11), ev("3", "b", "BackOff", 11), ev("4", "a", "Pulled", 11, 1, "Normal")], pods, since, seen, recent);
    expect(first).toEqual([expect.objectContaining({ what: "event", pod: "a", status: "Unhealthy", message: "boom" })]);
    // O mesmo evento se repetindo logo depois fica quieto; passado o intervalo, avisa de novo.
    expect(eventAlerts([ev("2", "a", "Unhealthy", 13, 2)], pods, since, seen, recent)).toEqual([]);
    expect(eventAlerts([ev("2", "a", "Unhealthy", 11 + QUIET_MS / 60_000, 3)], pods, since, seen, recent)).toHaveLength(1);
    expect(eventAlerts([ev("5", "a", "FailedMount", 14)], pods, since, seen, recent)).toHaveLength(1);
  });
});

describe("em quais clusters o monitor roda", () => {
  const watched = { a: ["Deployment/dev/web"], b: ["Pod/dev/api"], c: [] };
  const st = (status: string) => ({ status });

  it("roda em todos os clusters conectados com algo no monitor, ao mesmo tempo", () => {
    expect(monitoredClusters({ b: st("connected"), a: st("connected"), c: st("connected") }, watched, new Set())).toEqual(["a", "b"]);
  });

  it("conectar outro cluster, ou voltar para um já aberto, não para o monitor dos outros", () => {
    let running: ReadonlySet<string> = new Set(monitoredClusters({ a: st("connected") }, watched, new Set()));
    running = new Set(monitoredClusters({ a: st("connected"), b: st("connecting") }, watched, running));
    expect([...running]).toEqual(["a"]);
    running = new Set(monitoredClusters({ a: st("connected"), b: st("connected") }, watched, running));
    expect([...running]).toEqual(["a", "b"]);
    // Clicar de novo no cluster "a" o verifica outra vez: o monitor dele continua.
    expect(monitoredClusters({ a: st("connecting"), b: st("connected") }, watched, running)).toEqual(["a", "b"]);
    expect(monitoredClusters({ a: st("offline"), b: st("connected") }, watched, running)).toEqual(["a", "b"]);
  });

  it("não começa num cluster que ainda não conectou, e para quando precisa de login ou foi desconectado", () => {
    expect(monitoredClusters({ a: st("connecting"), b: st("offline") }, watched, new Set())).toEqual([]);
    const running = new Set(["a", "b"]);
    expect(monitoredClusters({ a: st("auth_failed"), b: st("sso_login_required") }, watched, running)).toEqual([]);
    expect(monitoredClusters({ b: st("connected") }, watched, running)).toEqual(["b"]);
  });
});
