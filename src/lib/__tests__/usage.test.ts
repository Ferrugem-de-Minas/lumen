import { describe, expect, it } from "vitest";
import { addSamples, dropPrefix, inWindow, nearest, niceScale, sumSamples, summary, timeTicks, valueAt, type UsageSample } from "../usage";

const s = (t: number, cpu = 0, memory = 0): UsageSample => ({ t, cpu, memory });

describe("histórico de uso dos pods", () => {
  it("guarda só os pods monitorados, e só o que coube na janela", () => {
    let h = addSamples({}, { "dev/a": { cpu: 0.1, memory: 10 }, "dev/x": { cpu: 1, memory: 1 } }, ["dev/a", "dev/b"], 1000, 5000);
    expect(h).toEqual({ "dev/a": [s(1000, 0.1, 10)] });
    h = addSamples(h, { "dev/a": { cpu: 0.2, memory: 20 } }, ["dev/a"], 4000, 5000);
    h = addSamples(h, { "dev/b": { cpu: 0.3, memory: 30 } }, ["dev/a", "dev/b"], 7000, 5000);
    // "a" ficou sem métrica nesta volta, mas guarda o que tinha; o ponto de 1000 saiu da janela.
    expect(h).toEqual({ "dev/a": [s(4000, 0.2, 20)], "dev/b": [s(7000, 0.3, 30)] });
    expect(addSamples(h, null, ["dev/a"], 7000, 5000)).toBe(h);
    expect(addSamples(h, { "dev/b": { cpu: 9, memory: 9 } }, ["dev/b"], 7000, 5000)).toBe(h);
    expect(addSamples(h, null, [], 20000, 5000)).toEqual({});
  });

  it("esquece um namespace inteiro", () => {
    const h = { "dev/a": [s(1)], "prod/a": [s(1)] };
    expect(dropPrefix(h, "dev/")).toEqual({ "prod/a": [s(1)] });
    expect(dropPrefix(h, "x/")).toBe(h);
  });

  it("recorta a janela levando o ponto anterior, para a linha começar na borda", () => {
    const l = [s(0), s(10), s(20), s(30)];
    expect(inWindow(l, 15, 25).map((x) => x.t)).toEqual([10, 20]);
    expect(inWindow(l, -5).map((x) => x.t)).toEqual([0, 10, 20, 30]);
    expect(inWindow(l, 100)).toEqual([s(30)]);
  });

  it("acha o ponto mais perto e o valor de um pod num momento", () => {
    expect(nearest([], 5)).toBe(-1);
    expect(nearest([0, 10, 20], 14)).toBe(1);
    expect(nearest([0, 10, 20], 16)).toBe(2);
    expect(nearest([0, 10, 20], 99)).toBe(2);
    const l = [s(0, 1), s(10, 2)];
    expect(valueAt(l, 11, "cpu", 5)).toBe(2);
    expect(valueAt(l, 40, "cpu", 5)).toBeNull();
  });

  it("soma pods de namespaces lidos em momentos um pouco diferentes", () => {
    const a = [s(0, 1, 10), s(15000, 2, 20)];
    const b = [s(2000, 0.5, 5), s(17000, 0.5, 5)];
    expect(sumSamples([a, b])).toEqual([s(0, 1.5, 15), s(15000, 2.5, 25)]);
    expect(sumSamples([])).toEqual([]);
  });

  it("resume mínimo, média, máximo e último", () => {
    expect(summary([], "cpu")).toBeNull();
    expect(summary([s(0, 1), s(1, 3), s(2, 2)], "cpu")).toEqual({ min: 1, avg: 2, max: 3, last: 2 });
  });

  it("escala redonda para o eixo e horas cheias para as marcas", () => {
    expect(niceScale(0.35)).toEqual({ top: 0.4, step: 0.1 });
    expect(niceScale(0)).toEqual({ top: 1, step: 0.25 });
    const mib = 1024 ** 2;
    expect(niceScale(300 * mib, 4, 1024)).toEqual({ top: 384 * mib, step: 128 * mib });
    const m = 60_000;
    expect(timeTicks(30_000, 15 * m + 30_000, 5)).toEqual([5 * m, 10 * m, 15 * m]);
    expect(timeTicks(5, 5)).toEqual([]);
  });
});
