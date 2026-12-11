import { expect, it } from "vitest";
import type { CellValue } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 2, operations: 10000 }
};

it.each(["IFERROR", "IFNA"])("caches numeric zero for %s blank results without changing nested blanks or empty text", name => {
  // Excel-cached examples: IronCalc cbb40012 xlsx/tests/calc_tests/LOGICAL/
  // IFERROR.xlsx!C12 and IFNA.xlsx!C8:C9. Only the cell-result boundary changes.
  const cases: readonly (readonly [string, CellValue])[] = [
    [`${name}(Z99,"err")`, { kind: "number", value: 0 }],
    [`${name}(NA(),Z99)`, { kind: "number", value: 0 }],
    [`${name}(Empty!Z99,"err")`, { kind: "number", value: 0 }],
    [`${name}(NA(),Empty!Z99)`, { kind: "number", value: 0 }],
    [`${name}(A1,"err")`, { kind: "number", value: 0 }],
    [`${name}(NA(),A1)`, { kind: "number", value: 0 }],
    [`${name}("","err")`, { kind: "string", value: "" }],
    [`${name}(NA(),"")`, { kind: "string", value: "" }],
    [`${name}(A2,"err")`, { kind: "string", value: "" }],
    [`${name}(NA(),A2)`, { kind: "string", value: "" }],
    [`${name}(0,"err")`, { kind: "number", value: 0 }],
    [`${name}(A3,"err")`, { kind: "number", value: 7 }],
    [`${name}(NA(),0)`, { kind: "number", value: 0 }],
    [`${name}(1/0,0)`, name === "IFERROR" ? { kind: "number", value: 0 } : { kind: "error", value: "#DIV/0!" }],
    [`ISNUMBER(${name}(Z99,"err"))`, { kind: "boolean", value: false }],
    [`COUNT(${name}(Z99,"err"))`, { kind: "number", value: 0 }],
    [`ISNUMBER(${name}(NA(),Z99))`, { kind: "boolean", value: false }],
    [`COUNT(${name}(NA(),Z99))`, { kind: "number", value: 0 }],
    ["ISNUMBER(B1)", { kind: "boolean", value: true }],
    ["COUNT(B1:B6)", { kind: "number", value: 6 }]
  ];
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Results", cells: [
    { row: 0, column: 0, value: { kind: "blank" } },
    { row: 1, column: 0, value: { kind: "string", value: "" } },
    { row: 2, column: 0, value: { kind: "number", value: 7 } },
    ...cases.map(([formula], row) => ({ row, column: 1, formula: `=${formula}`, value: { kind: "blank" as const } }))
  ] }, { id: "empty", name: "Empty", cells: [] }] }, context, true);
  expect(result.sheets[0]!.cells.filter(cell => cell.column === 1).map(cell =>
    [cell.formula, cell.value, cell.cachedResult])).toEqual(cases.map(([formula, value]) => [`=${formula}`, value, value]));
  expect(result.sheets[1]!.cells).toEqual([]);
});
