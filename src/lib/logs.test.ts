import { expect, it } from "vitest";
import { containerRun, mergeLines, type LogLine } from "./logs";

const l = (at: number, text = String(at), from = 0): LogLine => ({ at, text, from });

it("puts late lines of a slower pod in their place", () => {
  const out = mergeLines([l(1), l(3), l(5)], [l(2, "late", 1), l(5, "same", 1), l(6)], 100);
  expect(out.map((x) => x.text)).toEqual(["1", "late", "3", "5", "same", "6"]);
});

it("drops the oldest lines past the limit", () => {
  expect(mergeLines([l(1), l(2)], [l(3)], 2).map((x) => x.at)).toEqual([2, 3]);
});

it("knows when a container has logs", () => {
  const pod = (state: any) => ({ status: { containerStatuses: [{ name: "a", restartCount: 2, state }] } });
  expect(containerRun(pod({ running: {} }), "a")).toEqual({ restarts: 2, running: true });
  expect(containerRun(pod({ waiting: { reason: "CrashLoopBackOff" } }), "a")).toBeNull();
  expect(containerRun(pod({ running: {} }), "b")).toBeNull();
});
