import { expect, it } from "vitest";
import type { Cell, CellValue } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 200, sheets: 1, operations: 10000 }
};

it.each(["1900", "1904"] as const)("validates TIMEVALUE references and arrays in the %s calendar", dateSystem => {
  const invalid: CellValue = { kind: "error", value: "#VALUE!" };
  const cases: { input?: Omit<Cell, "row" | "column">; expected: CellValue }[] = [
    { input: { value: { kind: "number", value: 0.5 } }, expected: invalid },
    { input: { value: { kind: "number", value: 0.5 }, format: "hh:mm:ss" }, expected: invalid },
    { input: { value: { kind: "boolean", value: true } }, expected: invalid },
    { input: { value: { kind: "boolean", value: false } }, expected: invalid },
    { expected: invalid },
    { input: { value: { kind: "blank" } }, expected: invalid },
    ...["0.5", "4.35", "", "TRUE", "not a time"].map(value => ({
      input: { value: { kind: "string" as const, value } }, expected: invalid
    })),
    { input: { value: { kind: "string", value: "12:00:00" } }, expected: { kind: "number", value: 0.5 } },
    { input: { value: { kind: "string", value: "16:35" } }, expected: { kind: "number", value: 199 / 288 } },
    ...["=1/2", "=TIME(12,0,0)", "=1=1", "=1=0", '="0.5"', '=IF(TRUE,"4.35",0)', '=""'].map(formula => ({
      input: { formula, value: { kind: "blank" as const } }, expected: invalid
    })),
    { input: { formula: '=IF(TRUE,"12:00:00",0)', value: { kind: "blank" } }, expected: { kind: "number", value: 0.5 } },
    { input: { formula: "=1/0", value: { kind: "blank" } }, expected: { kind: "error", value: "#DIV/0!" } }
  ];
  const formula = `=TIMEVALUE(A1:A${cases.length})`;
  const cells: Cell[] = cases.flatMap(({ input }, row) => [
    ...(input ? [{ row, column: 0, ...input }] : []),
    { row, column: 1, formula: `=TIMEVALUE(A${row + 1})`, value: { kind: "blank" } }
  ]);
  cells.push({ row: 0, column: 2, formula, formulaGroup: "a", value: { kind: "blank" } });
  const output = recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "Times", cells,
    formulaGroups: [{ id: "a", kind: "array", expression: formula,
      range: { startRow: 0, endRow: cases.length - 1, startColumn: 2, endColumn: 2 } }]
  }] }, context, true);
  for (const column of [1, 2]) {
    expect(output.sheets[0]!.cells.filter(cell => cell.column === column).map(cell => cell.value)).toEqual(cases.map(item => item.expected));
  }
  expect(output.sheets[0]!.cells.filter(cell => cell.column === 1).map(cell => cell.formula)).toEqual(
    cases.map((_, row) => `=TIMEVALUE(A${row + 1})`));
});

it.each([
  ["0.5", "#VALUE!"], ["TRUE", "#VALUE!"], ["FALSE", "#VALUE!"],
  ["TIME(12,0,0)", "#VALUE!"], ["1=1", "#VALUE!"], ["1=0", "#VALUE!"],
  ['"0.5"', "#VALUE!"], ['"4.35"', "#VALUE!"], ['0.5&""', "#VALUE!"],
  ['IF(TRUE,"4.35",0)', "#VALUE!"], ['""', "#VALUE!"], ['"TRUE"', "#VALUE!"],
  ['" 0.5 "', "#VALUE!"], ['"50%"', "#VALUE!"], ['"$0.50"', "#VALUE!"],
  ['"12:00:00"', 0.5], ['"16:35"', 199 / 288], ['"12 PM"', 0.5],
  ['"2025-01-10 12:00:00"', 0.5], ['"November 28, 2026 12:00:00"', 0.5],
  ['IF(TRUE,"12:00:00",0)', 0.5], ["1/0", "#DIV/0!"]
] as const)("evaluates TIMEVALUE(%s) from the expression's type", (argument, value) => {
  const formula = `=TIMEVALUE(${argument})`;
  const output = recalculateWorkbook({ sheets: [{ id: "s", name: "Times", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(output.sheets[0]!.cells[0]).toMatchObject({ formula, value: {
    kind: typeof value === "number" ? "number" : "error", value
  } });
});
