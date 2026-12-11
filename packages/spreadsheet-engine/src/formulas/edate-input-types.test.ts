import { expect, it } from "vitest";
import type { Cell } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000 }
};

it.each([
  ["EDATE", true], ["EDATE", false], ["EOMONTH", true], ["EOMONTH", false]
] as const)("%s rejects %s date and month references, including formula results", (name, value) => {
  const cases: Omit<Cell, "row" | "column">[][] = [];
  for (const formula of [undefined, value ? "=TRUE()" : "=FALSE()", value ? "=1=1" : "=1=0"]) {
    const boolean: Omit<Cell, "row" | "column"> = { value: { kind: "boolean", value }, ...(formula ? { formula } : {}) };
    cases.push([boolean, { value: { kind: "number", value: 1 } }]);
    cases.push([{ value: { kind: "number", value: 45667 } }, boolean]);
  }
  const cells: Cell[] = cases.flatMap((inputs, row) => [
    ...inputs.map((input, column) => ({ row, column, ...input })),
    { row, column: 2, formula: `=${name}(A${row + 1},B${row + 1})`, value: { kind: "blank" } },
    { row, column: 3, formula: `=IF(ISERROR(C${row + 1}),"Rejected","Accepted")`, value: { kind: "blank" } }
  ]);
  const output = recalculateWorkbook({ sheets: [{ id: "s", name: "Renewals", cells }] }, context, true);
  const results = output.sheets[0]!.cells;
  expect(results.filter(cell => cell.column === 2).map(cell => cell.value)).toEqual(
    cases.map(() => ({ kind: "error", value: "#VALUE!" }))
  );
  expect(results.filter(cell => cell.column === 3).map(cell => cell.value)).toEqual(
    cases.map(() => ({ kind: "string", value: "Rejected" }))
  );
  expect(results.filter(cell => cell.column < 2).map(cell => cell.value)).toEqual(
    cases.flatMap(inputs => inputs.map(input => input.value))
  );
});

it.each([
  ["EDATE(45667,1)", 45698],
  ["EDATE(45667,-1)", 45636],
  ["EDATE(DATE(1987,11,30),1)", 32141],
  ["EDATE(45667,0)", 45667],
  ["EDATE(1/0,1)", "#DIV/0!"],
  ["EDATE(45667,1/0)", "#DIV/0!"],
  ["EOMONTH(44987,1)", 45046],
  ["EOMONTH(44987,0)", 45016],
  ["EOMONTH(44987,-1)", 44985],
  ["EOMONTH(1/0,1)", "#DIV/0!"],
  ["EOMONTH(44987,1/0)", "#DIV/0!"],
  ["SUM(TRUE,72)", 73]
] as const)("preserves %s", (formula, value) => {
  const output = recalculateWorkbook({ sheets: [{ id: "s", name: "Renewals", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(output.sheets[0]!.cells[0]!.value).toEqual({ kind: typeof value === "number" ? "number" : "error", value });
});
