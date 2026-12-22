import { beforeEach, expect, it, vi } from "vitest";
import type { ClusterStatus } from "../api/types";

// Each connect answers only when the test says so, to look at the status while it waits.
const pending = vi.hoisted(() => [] as ((v: unknown) => void)[]);
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => ({ label: "main", listen: async () => () => {} }) }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, a: any) => {
    if (cmd === "cluster_connect") return new Promise((r) => pending.push(() => r({ id: a.id, status: "connected", version: "v1", platform: null, message: null, defaultNamespace: "default" })));
    return Promise.resolve([]);
  },
}));

const { getState, setState } = await import("../state/store");
const { openCluster } = await import("./clusters");
const connected = (id: string): ClusterStatus => ({ id, status: "connected", version: "v1", platform: null, message: null, defaultNamespace: "default" });

beforeEach(() => {
  pending.length = 0;
  setState({ active: "a", view: "pod-monitor", statuses: { a: connected("a") } });
});

it("opening a second cluster leaves the first one connected", async () => {
  const done = openCluster("b", true);
  expect(getState().statuses.b.status).toBe("connecting");
  expect(getState().statuses.a.status).toBe("connected");
  pending.shift()!(null);
  await done;
  expect(getState().statuses).toMatchObject({ a: { status: "connected" }, b: { status: "connected" } });
});

it("going back to a connected cluster from the hotbar keeps it connected while it is checked again", async () => {
  setState({ active: "b", statuses: { a: connected("a"), b: connected("b") } });
  const done = openCluster("a", false);
  expect(getState().active).toBe("a");
  expect(getState().statuses.a.status).toBe("connected");
  pending.shift()!(null);
  await done;
  expect(getState().statuses.a.status).toBe("connected");
});

it("the reconnect button still shows that it is connecting", async () => {
  const done = openCluster("a", true);
  expect(getState().statuses.a.status).toBe("connecting");
  pending.shift()!(null);
  await done;
});
