import assert from "node:assert/strict";
import { it } from "node:test";
import type { Cell } from "@poe-code/spreadsheet-engine";
import type { MetadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { xlsxDataBars } from "./xlsx-data-bars.js";

const namespace = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const node = (name: string, attributes: Record<string, string> = {}, children: MetadataNode[] = []): MetadataNode => ({ name, namespace, attributes, children, text: "" });
const cells: Cell[] = [1, 2, 3].map((value, row) => ({ row, column: 0, value: { kind: "number", value } }));
const rule = (low: MetadataNode, high: MetadataNode, attributes: Record<string, string> = {}) => node("cfRule", { type: "dataBar" }, [node("dataBar", attributes, [low, high, node("color", { rgb: "FF123456" })])]);
for (const type of ["num", "percent", "percentile"]) it(`uses ${type} thresholds and clamps lengths`, () => {
  const lower = type === "num" ? "1.5" : "25", upper = type === "num" ? "2.5" : "75";
  const bars = xlsxDataBars(rule(node("cfvo", { type, val: lower }), node("cfvo", { type, val: upper })), undefined, cells, undefined, () => {});
  assert.deepEqual([...bars.values()].map(bar => bar.end), [0.1, 0.5, 0.9]);
});
it("uses automatic proportions and overrides gradients and visibility while inheriting the classic color", () => {
  const classic = rule(node("cfvo", { type: "min" }), node("cfvo", { type: "max" }));
  const linked = node("cfRule", {}, [node("dataBar", { minLength: "0", maxLength: "100", gradient: "false", showValue: "0" }, [node("cfvo", { type: "autoMin" }), node("cfvo", { type: "autoMax" })])]);
  const bars = [...xlsxDataBars(classic, linked, cells, undefined, () => {}).values()];
  assert.deepEqual(bars.map(bar => bar.end), [1 / 3, 2 / 3, 1]);
  assert.ok(bars.every(bar => !bar.gradient && !bar.showValue));
  assert.deepEqual(bars[0]!.color, [18 / 255, 52 / 255, 86 / 255]);
});
it("uses cached numeric formulas and ignores text and blanks", () => {
  const formula: Cell = { row: 4, column: 0, value: { kind: "blank" }, cachedResult: { kind: "number", value: 2 }, formula: "=1+1" };
  const bars = xlsxDataBars(rule(node("cfvo", { type: "min" }), node("cfvo", { type: "max" })), undefined,
    [...cells, formula, { row: 5, column: 0, value: { kind: "string", value: "100" } }], undefined, () => {});
  assert.equal(bars.size, 4);
  assert.equal(bars.get(formula)!.end, 0.5);
});
it("refuses unsupported thresholds and preserves resource cancellation", () => {
  assert.throws(() => xlsxDataBars(rule(node("cfvo", { type: "formula", val: "SUM(A1)" }), node("cfvo", { type: "max" })), undefined, cells, undefined, () => {}), /Unsupported XLSX data bar/u);
  const reason = new Error("cancelled");
  assert.throws(() => xlsxDataBars(rule(node("cfvo", { type: "min" }), node("cfvo", { type: "max" })), undefined, cells, undefined, () => { throw reason; }), error => error === reason);
});

for (const [axisPosition, start, ends] of [
  ["automatic", 1 / 3, [0, 1 / 3, 1]],
  ["middle", 0.5, [0.275, 0.5, 0.95]],
  ["none", 0, [0.1, 0.1 + 0.8 / 3, 0.9]],
] as const) it(`matches native ${axisPosition} axis geometry and mirrors right-to-left bars`, () => {
  const mixed: Cell[] = [-3, 0, 6].map((value, row) => ({ row, column: 0, value: { kind: "number", value } }));
  const classic = rule(node("cfvo", { type: "min" }), node("cfvo", { type: "max" }));
  for (const direction of ["leftToRight", "rightToLeft"]) {
    const linked = node("cfRule", {}, [node("dataBar", { axisPosition, direction, minLength: "0", maxLength: "100" }, [
      node("cfvo", { type: "autoMin" }), node("cfvo", { type: "autoMax" }), node("axisColor", { rgb: "FF008040" }),
    ])]);
    const bars = [...xlsxDataBars(classic, linked, mixed, undefined, () => {}).values()];
    const mirror = (n: number) => direction === "rightToLeft" ? 1 - n : n;
    bars.forEach((bar, i) => {
      assert.equal(bar.start, mirror(start));
      assert.ok(Math.abs(bar.end - mirror(ends[i]!)) < 1e-12, `endpoint ${bar.end}`);
      assert.deepEqual(bar.axisColor, axisPosition === "none" ? undefined : [0, 128 / 255, 64 / 255]);
    });
  }
});
it("rejects unknown axis modes even without numeric cells", () => {
  for (const population of [cells, []]) assert.throws(() => xlsxDataBars(
    rule(node("cfvo", { type: "min" }), node("cfvo", { type: "max" }), { axisPosition: "diagonal" }),
    undefined, population, undefined, () => {}), /Unsupported XLSX data bar/u);
});
