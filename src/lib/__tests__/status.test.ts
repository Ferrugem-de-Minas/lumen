import { describe, expect, it } from "vitest";
import { podStatus, podRestarts, workloadReady, nodeStatus } from "../status";
import { age, bytes, cores, cpuCores, memBytes } from "../format";
import type { KObject } from "../../api/types";

const pod = (status: any, extra: any = {}): KObject => ({ metadata: { name: "p", uid: "1", ...extra }, spec: { containers: [{ name: "c" }] }, status });

describe("podStatus (mesmas regras do Lens/kubectl)", () => {
  it("CrashLoopBackOff vence a fase Running", () => {
    expect(podStatus(pod({ phase: "Running", containerStatuses: [{ name: "c", ready: false, state: { waiting: { reason: "CrashLoopBackOff" } } }] }))).toEqual({ text: "CrashLoopBackOff", tone: "bad" });
  });
  it("Init falhando", () => {
    expect(podStatus(pod({ phase: "Pending", initContainerStatuses: [{ name: "i", state: { terminated: { exitCode: 1, reason: "Error" } } }] })).text).toBe("Init:Error");
  });
  it("Terminating quando tem deletionTimestamp", () => {
    expect(podStatus(pod({ phase: "Running" }, { deletionTimestamp: "2026-01-01T00:00:00Z" })).text).toBe("Terminating");
  });
  it("Completed", () => {
    expect(podStatus(pod({ phase: "Succeeded" })).text).toBe("Completed");
  });
  it("conta reinícios", () => {
    expect(podRestarts(pod({ containerStatuses: [{ restartCount: 2 }, { restartCount: 3 }] }))).toBe(5);
  });
});

describe("workloads e nós", () => {
  it("deployment parcialmente pronto", () => {
    expect(workloadReady({ kind: "Deployment", metadata: { name: "d", uid: "1" }, spec: { replicas: 3 }, status: { readyReplicas: 1 } })).toEqual({ text: "1/3", tone: "warn" });
  });
  it("nó cordonado", () => {
    expect(nodeStatus({ metadata: { name: "n", uid: "1" }, spec: { unschedulable: true }, status: { conditions: [{ type: "Ready", status: "True" }] } }).text).toBe("SchedulingDisabled");
  });
});

describe("formatação", () => {
  it("quantidades", () => {
    expect(cpuCores("250m")).toBe(0.25);
    expect(memBytes("128Mi")).toBe(134217728);
    expect(cores(0.25)).toBe("250m");
    expect(bytes(1536)).toBe("1.5 KiB");
  });
  it("idade", () => {
    expect(age(new Date(Date.now() - 90_000).toISOString())).toBe("1m");
  });
});
