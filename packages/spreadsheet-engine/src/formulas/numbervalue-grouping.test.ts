import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000 }
};

it.each([
  ['NUMBERVALUE("1,00,000.50",".",",")', 100000.5],
  ['NUMBERVALUE("1,0,0.5")', 100.5],
  ['NUMBERVALUE("1,234.50")', 1234.5],
  ['NUMBERVALUE("1234.50")', 1234.5],
  ['NUMBERVALUE(",1,,0,0,.5")', 100.5],
  ['NUMBERVALUE("-1,00,000.50")', -100000.5],
  ['NUMBERVALUE("1,2,5%")', 1.25],
  ['NUMBERVALUE("1,0,0.5e2")', 10050],
  ['NUMBERVALUE("1.00.000,50",",",".")', 100000.5],
  ['NUMBERVALUE("1.0.0,5",",",".")', 100.5],
  ['NUMBERVALUE("1😀0😀0٫5","٫","😀")', 100.5],
  ['NUMBERVALUE("1, 0, 0 . 5")', 100.5],
  ['NUMBERVALUE("1.23,45")', "#VALUE!"],
  ['NUMBERVALUE("1,23.45",",",".")', "#VALUE!"],
  ['NUMBERVALUE("1,0,0.5,")', "#VALUE!"],
  ['NUMBERVALUE("1,0,0.5.5")', "#VALUE!"],
  ['NUMBERVALUE("1.0.0,5,5",",",".")', "#VALUE!"],
  ['NUMBERVALUE("1.5.5")', "#VALUE!"],
  ['VALUE("1,00,000.50")', "#VALUE!"],
  ['VALUE("1,0,0.5")', "#VALUE!"],
  ['VALUE("1,234.50")', 1234.5]
] as const)("handles grouping in %s", (formula, expected) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({
    kind: typeof expected === "number" ? "number" : "error", value: expected
  });
});
