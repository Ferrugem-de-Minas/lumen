import { describe, expect, it } from "vitest";
import { hiddenColumns, toggleColumn } from "../columns";

const cols = [{ key: "namespace" }, { key: "status" }, { key: "node" }, { key: "qos", hidden: true }];

describe("menu de colunas", () => {
  it("sem preferência salva, esconde só as marcadas no catálogo", () => {
    expect([...hiddenColumns(cols)]).toEqual(["qos"]);
  });
  it("a preferência salva vence, mesmo vazia", () => {
    expect([...hiddenColumns(cols, ["node"])]).toEqual(["node"]);
    expect([...hiddenColumns(cols, [])]).toEqual([]);
  });
  it("mostra e esconde mantendo a ordem das colunas", () => {
    expect(toggleColumn(cols, undefined, "qos")).toEqual([]);
    expect(toggleColumn(cols, undefined, "namespace")).toEqual(["namespace", "qos"]);
    expect(toggleColumn(cols, ["node"], "status")).toEqual(["status", "node"]);
  });
  it("o nome nunca some", () => {
    expect(toggleColumn(cols, [], "name")).toEqual([]);
    expect(hiddenColumns(cols, ["name"]).has("name")).toBe(false);
  });
});
