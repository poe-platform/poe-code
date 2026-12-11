import { expect, it } from "vitest";
import type { CellValue } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const cases: readonly { name: string; amounts: readonly CellValue[]; criterion: string; min: CellValue; max: CellValue }[] = [
  { name: "no matching criteria", amounts: [{ kind: "number", value: 5 }, { kind: "number", value: 7 }], criterion: "missing", min: { kind: "number", value: 0 }, max: { kind: "number", value: 0 } },
  { name: "matching blanks", amounts: [{ kind: "blank" }, { kind: "blank" }], criterion: "known", min: { kind: "number", value: 0 }, max: { kind: "number", value: 0 } },
  { name: "matching text only", amounts: [{ kind: "string", value: "5" }, { kind: "string", value: "text" }], criterion: "known", min: { kind: "number", value: 0 }, max: { kind: "number", value: 0 } },
  { name: "positive numbers alongside blanks", amounts: [{ kind: "blank" }, { kind: "number", value: 5 }, { kind: "number", value: 7 }], criterion: "known", min: { kind: "number", value: 5 }, max: { kind: "number", value: 7 } },
  { name: "negative numbers alongside blanks", amounts: [{ kind: "number", value: -5 }, { kind: "blank" }, { kind: "number", value: -3 }], criterion: "known", min: { kind: "number", value: -5 }, max: { kind: "number", value: -3 } },
  { name: "numeric zero", amounts: [{ kind: "blank" }, { kind: "number", value: 0 }], criterion: "known", min: { kind: "number", value: 0 }, max: { kind: "number", value: 0 } },
  { name: "selected error after a number", amounts: [{ kind: "number", value: 5 }, { kind: "error", value: "#N/A" }], criterion: "known", min: { kind: "error", value: "#N/A" }, max: { kind: "error", value: "#N/A" } },
  { name: "unselected error", amounts: [{ kind: "error", value: "#DIV/0!" }], criterion: "missing", min: { kind: "number", value: 0 }, max: { kind: "number", value: 0 } }
];

it.each(cases)("calculates conditional extrema with $name", ({ amounts, criterion, min, max }) => {
  const formulas = ["MINIFS", "MAXIFS"].map(name => `=${name}(A1:A${amounts.length},B1:B${amounts.length},"${criterion}")`);
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "MinMax", cells: [
    ...amounts.map((value, row) => ({ row, column: 0, value })),
    ...amounts.map((_, row) => ({ row, column: 1, value: { kind: "string" as const, value: "known" } })),
    ...formulas.map((formula, row) => ({ row, column: 3, formula, value: { kind: "blank" as const } }))
  ] }] }, {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  }, true);
  expect(book.sheets[0]!.cells.filter(cell => cell.column === 3).map(cell => cell.value)).toEqual([min, max]);
});

it.each([
  '=AVERAGEIF(B1:B2,"missing",A1:A2)',
  '=AVERAGEIFS(A1:A2,B1:B2,"missing")',
  '=AVERAGEIF(B3:B4,"",A3:A4)',
  '=AVERAGEIFS(A3:A4,B3:B4,"")'
])("preserves division by zero for %s", formula => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Average", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 5 } },
    { row: 1, column: 0, value: { kind: "number", value: 7 } },
    { row: 0, column: 1, value: { kind: "string", value: "known" } },
    { row: 1, column: 1, value: { kind: "string", value: "known" } },
    { row: 0, column: 3, formula, value: { kind: "blank" } }
  ] }] }, {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  }, true);
  expect(book.sheets[0]!.cells.find(cell => cell.column === 3)!.value).toEqual({ kind: "error", value: "#DIV/0!" });
});
