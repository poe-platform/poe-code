import { expect, it } from "vitest";
import type { Cell, CellValue } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000 }
};

it.each(["1900", "1904"] as const)("validates DATEVALUE cell types in the %s calendar", dateSystem => {
  const serial = dateSystem === "1904" ? 44205 : 45667;
  const cases: { input?: Omit<Cell, "row" | "column">; expected: CellValue }[] = [
    { input: { value: { kind: "number", value: 72 } }, expected: { kind: "error", value: "#VALUE!" } },
    { input: { value: { kind: "number", value: serial }, format: "yyyy-mm-dd" }, expected: { kind: "error", value: "#VALUE!" } },
    { input: { value: { kind: "boolean", value: true } }, expected: { kind: "error", value: "#VALUE!" } },
    { input: { value: { kind: "boolean", value: false } }, expected: { kind: "error", value: "#VALUE!" } },
    { expected: { kind: "error", value: "#VALUE!" } },
    { input: { value: { kind: "blank" } }, expected: { kind: "error", value: "#VALUE!" } },
    { input: { value: { kind: "string", value: "2025-01-10" } }, expected: { kind: "number", value: serial } },
    { input: { value: { kind: "string", value: "10-Jan-2025" } }, expected: { kind: "number", value: serial } },
    { input: { value: { kind: "string", value: "not a date" } }, expected: { kind: "error", value: "#VALUE!" } },
    { input: { formula: "=DATE(2025,1,10)", value: { kind: "blank" } }, expected: { kind: "error", value: "#VALUE!" } },
    { input: { formula: "=1=1", value: { kind: "blank" } }, expected: { kind: "error", value: "#VALUE!" } },
    { input: { formula: '=IF(TRUE,"2025-01-10",0)', value: { kind: "blank" } }, expected: { kind: "number", value: serial } },
    { input: { formula: '="10-Jan-2025"', value: { kind: "blank" } }, expected: { kind: "number", value: serial } },
    { input: { formula: '=""', value: { kind: "blank" } }, expected: { kind: "error", value: "#VALUE!" } },
    { input: { formula: "=1/0", value: { kind: "blank" } }, expected: { kind: "error", value: "#DIV/0!" } }
  ];
  const cells: Cell[] = cases.flatMap(({ input }, row) => [
    ...(input ? [{ row, column: 0, ...input }] : []),
    { row, column: 1, formula: `=DATEVALUE(A${row + 1})`, value: { kind: "blank" } },
    { row, column: 2, formula: `=IF(ISERROR(B${row + 1}),"Rejected","Accepted")`, value: { kind: "blank" } }
  ]);
  const output = recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "Dates", cells }] }, context, true);
  expect(output.sheets[0]!.cells.filter(cell => cell.column === 1).map(cell => cell.value)).toEqual(cases.map(item => item.expected));
  expect(output.sheets[0]!.cells.filter(cell => cell.column === 2).map(cell => cell.value)).toEqual(cases.map(({ expected }) => ({
    kind: "string", value: expected.kind === "error" ? "Rejected" : "Accepted"
  })));
});

it.each([
  ["DATEVALUE(72)", "#VALUE!"],
  ["DATEVALUE(TRUE)", "#VALUE!"],
  ["DATEVALUE(FALSE)", "#VALUE!"],
  ["DATEVALUE(DATE(2025,1,10))", "#VALUE!"],
  ["DATEVALUE(1=1)", "#VALUE!"],
  ['DATEVALUE(IF(TRUE,"2025-01-10",0))', 45667],
  ['DATEVALUE("10-Jan-2025")', 45667],
  ['DATEVALUE("")', "#VALUE!"],
  ["DATEVALUE(1/0)", "#DIV/0!"],
  ['TIMEVALUE("12:00:00")', 0.5],
  ["YEAR(45667)", 2025],
  ["SUM(TRUE,72)", 73]
] as const)("evaluates %s without changing other numeric coercion", (formula, value) => {
  const output = recalculateWorkbook({ sheets: [{ id: "s", name: "Dates", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(output.sheets[0]!.cells[0]!.value).toEqual({ kind: typeof value === "number" ? "number" : "error", value });
});

it("validates each DATEVALUE input in array formulas", () => {
  const formula = "=DATEVALUE(A1:A5)";
  const output = recalculateWorkbook({ sheets: [{ id: "s", name: "Dates",
    formulaGroups: [{ id: "a", kind: "array", expression: formula,
      range: { startRow: 0, endRow: 4, startColumn: 1, endColumn: 1 } }],
    cells: [
      { row: 0, column: 0, value: { kind: "number", value: 45667 } },
      { row: 1, column: 0, value: { kind: "boolean", value: true } },
      { row: 3, column: 0, value: { kind: "string", value: "10-Jan-2025" } },
      { row: 4, column: 0, value: { kind: "error", value: "#N/A" } },
      { row: 0, column: 1, formula, formulaGroup: "a", value: { kind: "blank" } }
    ] }] }, context, true);
  expect(output.sheets[0]!.cells.filter(cell => cell.column === 1).map(cell => cell.value)).toEqual([
    { kind: "error", value: "#VALUE!" }, { kind: "error", value: "#VALUE!" },
    { kind: "error", value: "#VALUE!" }, { kind: "number", value: 45667 },
    { kind: "error", value: "#N/A" }
  ]);
});
