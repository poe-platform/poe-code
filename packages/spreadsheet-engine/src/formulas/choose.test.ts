import { expect, it } from "vitest";
import type { CellValue } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/LOOKUP_AND_REFERENCE/CHOOSE.xlsx, CHOOSE!B22/B24.
it.each<[string, CellValue]>([
  ['CHOOSE(TRUE,"first","second")', { kind: "string", value: "first" }],
  ['CHOOSE(A1,"first")', { kind: "string", value: "first" }],
  ['CHOOSE(FALSE,"first")', { kind: "error", value: "#VALUE!" }],
  ['CHOOSE(A2,"first")', { kind: "error", value: "#VALUE!" }],
  ['CHOOSE(A5,"first")', { kind: "error", value: "#DIV/0!" }],
  ['CHOOSE(1/0,"first")', { kind: "error", value: "#DIV/0!" }],
  ['CHOOSE(NA(),"first")', { kind: "error", value: "#N/A" }],
  ['CHOOSE(#REF!,"first")', { kind: "error", value: "#REF!" }],
  ['CHOOSE(1.9,"first","second")', { kind: "string", value: "first" }],
  ['CHOOSE(2,"first","second")', { kind: "string", value: "second" }],
  ['CHOOSE(0,"first")', { kind: "error", value: "#VALUE!" }],
  ['CHOOSE(-1,"first")', { kind: "error", value: "#VALUE!" }],
  ['CHOOSE(2,"first")', { kind: "error", value: "#VALUE!" }],
  ['CHOOSE("1","first")', { kind: "error", value: "#VALUE!" }],
  ['CHOOSE(TRUE)', { kind: "error", value: "#VALUE!" }],
  ['CHOOSE()', { kind: "error", value: "#VALUE!" }],
  ['CHOOSE(TRUE,"first",1/0)', { kind: "string", value: "first" }],
  ['CHOOSE(TRUE,"first",B1)', { kind: "string", value: "first" }],
  ['CHOOSE(2,B1,"second")', { kind: "string", value: "second" }],
  ['CHOOSE(TRUE,1/0,"second")', { kind: "error", value: "#DIV/0!" }],
  ['ROW(CHOOSE(TRUE,A5))', { kind: "number", value: 5 }]
])("evaluates %s", (formula, expected) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, value: { kind: "boolean", value: true } },
    { row: 1, column: 0, value: { kind: "boolean", value: false } },
    { row: 4, column: 0, value: { kind: "blank" }, formula: "=1/0" },
    { row: 0, column: 1, value: { kind: "blank" }, formula: `=${formula}` }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells.find(cell => cell.column === 1)!.value).toEqual(expected);
});
