import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  ["=ERF(0.5,A1)", -0.5204998778130465],
  ["=ERF(0.5,A2)", -0.5204998778130465],
  ["=ERF(0.5,A1:A1)", -0.5204998778130465],
  ["=ERF(0.5,IF(TRUE,A1,1))", -0.5204998778130465],
  ["=ERF(0.5,0)", -0.5204998778130465],
  ["=ERF(0.5)", 0.5204998778130465],
  ["=ERF(0.5,)", 0.5204998778130465],
  ["=ERF(7,A1)", -1],
  ["=ERF(0.5,NA())", "#N/A"],
  ['=ERF(0.5,"")', "#VALUE!"]
] as const)("distinguishes supplied blank ERF endpoints in %s", (formula, expected) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
    { row: 1, column: 0, value: { kind: "blank" } },
    { row: 0, column: 1, formula, value: { kind: "blank" } }
  ] }] }, {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true).sheets[0]!.cells.find(cell => cell.column === 1)!.value;
  if (typeof expected === "number") {
    expect(result.kind).toBe("number");
    if (result.kind === "number") expect(result.value).toBeCloseTo(expected, 14);
  } else expect(result).toEqual({ kind: "error", value: expected });
});
