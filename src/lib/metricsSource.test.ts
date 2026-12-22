import { expect, it } from "vitest";
import { headersText, parseHeaders } from "./metricsSource";
import { timeTicks } from "./usage";

it("reads and writes headers", () => {
  const h = parseHeaders("X-Scope-OrgID: team\n\n Authorization : Basic a:b ");
  expect(h).toEqual({ "X-Scope-OrgID": "team", Authorization: "Basic a:b" });
  expect(parseHeaders(headersText(h))).toEqual(h);
  expect(() => parseHeaders("no value")).toThrow();
  expect(() => parseHeaders("bad name: x")).toThrow();
});

it("spreads the ticks of a week over local days", () => {
  const to = new Date(2026, 5, 15, 13, 20).getTime();
  const ticks = timeTicks(to - 7 * 86_400_000, to, 7);
  expect(ticks.length).toBeGreaterThan(2);
  expect(ticks.length).toBeLessThan(9);
  expect(ticks.every((t) => new Date(t).getHours() === 0 && new Date(t).getMinutes() === 0)).toBe(true);
});
