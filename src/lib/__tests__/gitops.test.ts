import { describe, expect, it } from "vitest";
import { argoSyncPatch, canPause, gitopsRefs, gitopsSource, gitopsState, managedBy, pausePatch, sourceOf } from "../gitops";
import type { KObject } from "../../api/types";

const argo = { group: "argoproj.io" };
const flux = { group: "kustomize.toolkit.fluxcd.io" };
const app = (status: any, spec: any = {}, more: any = {}): KObject => ({ kind: "Application", metadata: { name: "a", namespace: "argocd", uid: "u" }, spec, status, ...more });
const ks = (status: any, spec: any = {}, generation = 1): KObject => ({ kind: "Kustomization", metadata: { name: "k", namespace: "flux-system", uid: "u", generation }, spec, status });
const ready = (status: string, reason = "r", message = "") => [{ type: "Ready", status, reason, message }];

describe("Argo CD", () => {
  it("says what is wrong before saying that it is healthy", () => {
    const ok = { sync: { status: "Synced", revision: "0123456789abcdef0123456789abcdef01234567" }, health: { status: "Healthy" } };
    expect(gitopsState(argo, app(ok, { syncPolicy: { automated: {} } }))).toMatchObject({ text: "Healthy", tone: "ok", sync: "Synced", revision: "01234567", paused: false });
    expect(gitopsState(argo, app({ ...ok, sync: { status: "OutOfSync" } })).tone).toBe("warn");
    expect(gitopsState(argo, app({ ...ok, conditions: [{ type: "ComparisonError", message: "no repo" }] }))).toMatchObject({ tone: "bad", message: "no repo" });
    expect(gitopsState(argo, app({ ...ok, operationState: { phase: "Failed", message: "denied" } }))).toMatchObject({ tone: "bad", text: "Sync Failed", message: "denied" });
    // A new sync hides the failure of the one before.
    expect(gitopsState(argo, app({ ...ok, operationState: { phase: "Failed" } }, {}, { operation: {} }))).toMatchObject({ busy: true, tone: "info" });
    expect(gitopsState(argo, app(undefined)).tone).toBe("warn");
  });
  it("knows when the automatic sync is off", () => {
    expect(gitopsState(argo, app({}, { syncPolicy: { automated: { enabled: false } } })).paused).toBe(true);
    expect(gitopsState(argo, app({})).paused).toBe(true);
    expect(canPause(argo, app({}))).toBe(false);
    expect(pausePatch(argo, true)).toEqual({ spec: { syncPolicy: { automated: { enabled: false } } } });
  });
  it("syncs with the options and the retry of the app", () => {
    const o = app({}, { syncPolicy: { syncOptions: ["CreateNamespace=true"], retry: { limit: 3 } } });
    expect(argoSyncPatch(o, false).operation).toEqual({ initiatedBy: { username: "lumen" }, retry: { limit: 3 }, sync: { syncOptions: ["CreateNamespace=true"] } });
    expect(argoSyncPatch(app({}), true).operation.sync).toEqual({ prune: true });
  });
  it("lists the resources, problems first, and the sources", () => {
    const list = managedBy(argo, app({ resources: [{ kind: "Service", name: "s", status: "Synced" }, { kind: "ConfigMap", name: "old", status: "OutOfSync", requiresPruning: true }, { group: "apps", kind: "Deployment", name: "d", status: "Synced", health: { status: "Degraded" } }] }));
    expect(list.map((m) => m.name)).toEqual(["d", "old", "s"]);
    expect(list[1].prune).toBe(true);
    expect(gitopsSource(argo, app({}, { sources: [{ repoURL: "https://c", chart: "x", targetRevision: "1.0" }, { repoURL: "https://g", path: "p" }] }))).toBe("https://c x @1.0, https://g p");
  });
});

describe("Flux", () => {
  it("reads the Ready condition", () => {
    expect(gitopsState(flux, ks({ conditions: ready("True"), lastAppliedRevision: "main@sha1:0123456789abcdef0123456789abcdef01234567", lastAttemptedRevision: "main@sha1:0123456789abcdef0123456789abcdef01234567" }))).toMatchObject({ text: "Ready", tone: "ok", sync: "Synced", revision: "main@01234567" });
    expect(gitopsState(flux, ks({ conditions: ready("False", "BuildFailed", "bad yaml"), lastAttemptedRevision: "b" }))).toMatchObject({ text: "BuildFailed", tone: "bad", sync: "OutOfSync", message: "bad yaml" });
    expect(gitopsState(flux, ks({ conditions: ready("Unknown") })).busy).toBe(true);
    expect(gitopsState(flux, ks({ conditions: ready("True"), observedGeneration: 1 }, {}, 2)).text).toBe("Reconciling");
    expect(gitopsState(flux, ks({ conditions: ready("True") }, { suspend: true }))).toMatchObject({ text: "Suspended", paused: true });
    expect(gitopsState(flux, ks(undefined)).text).toBe("Unknown");
  });
  it("reads the inventory and the source", () => {
    const o = ks({ inventory: { entries: [{ id: "dev_web_apps_Deployment", v: "v1" }, { id: "_system__reader_rbac.authorization.k8s.io_ClusterRole", v: "v1" }, { id: "dev_cfg__ConfigMap", v: "v1" }] } }, { sourceRef: { kind: "GitRepository", name: "repo" }, path: "./apps" });
    expect(managedBy(flux, o)).toEqual([
      { namespace: "dev", name: "web", group: "apps", kind: "Deployment" },
      { namespace: "", name: "system:reader", group: "rbac.authorization.k8s.io", kind: "ClusterRole" },
      { namespace: "dev", name: "cfg", group: "", kind: "ConfigMap" },
    ]);
    expect(sourceOf(o)).toEqual({ kind: "GitRepository", name: "repo", namespace: "flux-system" });
    expect(gitopsSource(flux, o)).toBe("GitRepository/repo ./apps");
  });
});

it("finds the kinds of the cluster, and not others with the same name", () => {
  const r = (group: string, kind: string) => ({ group, kind, version: "v1", plural: "x", namespaced: true });
  expect(gitopsRefs([r("app.k8s.io", "Application"), r("helm.toolkit.fluxcd.io", "HelmRelease"), r("argoproj.io", "Application"), r("argoproj.io", "Workflow")]).map((x) => x.group)).toEqual(["argoproj.io", "helm.toolkit.fluxcd.io"]);
});
