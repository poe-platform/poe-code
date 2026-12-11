import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000 }
};

// Excel caches 3000 for NUMBERVALUE!D6 in IronCalc's TEXT/NUMBERVALUE.xlsx:
// https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/TEXT/NUMBERVALUE.xlsx
it.each([
  ['NUMBERVALUE("3\n000")', 3000],
  ['NUMBERVALUE("3"&CHAR(10)&"000")', 3000],
  ['NUMBERVALUE("3 000")', 3000],
  ['NUMBERVALUE("3\t000")', 3000],
  ['NUMBERVALUE("3000")', 3000],
  ['NUMBERVALUE("3x\n000")', "#VALUE!"],
  ['NUMBERVALUE("1.5\n.5")', "#VALUE!"]
] as const)("handles line feeds in %s", (formula, expected) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Deposits", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({
    kind: typeof expected === "number" ? "number" : "error", value: expected
  });
});

it.each(["3\n000", "3x000"])("recalculates a deposit total from literal text %j", text => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Deposits", cells: [
    { row: 1, column: 0, value: { kind: "string", value: text } },
    { row: 1, column: 1, formula: "=NUMBERVALUE(A2)", value: { kind: "blank" } },
    { row: 1, column: 2, formula: "=10000+IFERROR(B2,0)", value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells.map(cell => cell.value)).toEqual([
    { kind: "string", value: text },
    text === "3\n000" ? { kind: "number", value: 3000 } : { kind: "error", value: "#VALUE!" },
    { kind: "number", value: text === "3\n000" ? 13000 : 10000 }
  ]);
});
