import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";
import { defaultSsconvertLimits } from "../engine.js";

it.each([
  ['CONCATENATE(D1:D3,"!")', 0, 1, "string", "Hello!"],
  ['CONCATENATE(D1:D3,"!")', 1, 1, "string", " !"],
  ['CONCATENATE(D1:D3,"!")', 2, 1, "string", "World!"],
  ['CONCATENATE(D1:D3,"!")', 3, 1, "error", "#VALUE!"],
  ['CONCATENATE(D1:F1,"!")', 4, 4, "string", " !"],
  ['CONCATENATE(D1:F1,"!")', 4, 1, "error", "#VALUE!"],
  ['CONCATENATE(D1:E2,"!")', 1, 1, "error", "#VALUE!"],
  ['CONCATENATE(D1:D1,"!")', 4, 1, "string", "Hello!"],
  ['CONCATENATE(Words,"!")', 2, 1, "string", "World!"],
  ['CONCATENATE(Other!D1:D3,"!")', 1, 1, "string", "elsewhere!"],
  ['CONCATENATE(D1:D4,"!")', 1, 1, "string", " !"],
  ['CONCATENATE(D1:D4,"!")', 3, 1, "error", "#DIV/0!"],
  ['CONCATENATE(D1,D2,D3,"!")', 4, 1, "string", "Hello World!"],
  ['CONCAT(D1:D3,"!")', 4, 1, "string", "Hello World!"],
  ['TEXTJOIN("",TRUE,D1:D3,"!")', 4, 1, "string", "Hello World!"],
] as const)("evaluates %s at row %s column %s", (formula, row, column, kind, value) => {
  const book = recalculateWorkbook({
    names: [{ name: "Words", expression: "=Sheet!$D$1:$D$3" }],
    sheets: [{ id: "sheet", name: "Sheet", cells: [
      { row: 0, column: 3, value: { kind: "string", value: "Hello" } },
      { row: 1, column: 3, value: { kind: "string", value: " " } },
      { row: 2, column: 3, value: { kind: "string", value: "World" } },
      { row: 3, column: 3, value: { kind: "error", value: "#DIV/0!" } },
      { row: 0, column: 4, value: { kind: "string", value: " " } },
      { row: 0, column: 5, value: { kind: "string", value: "World" } },
      { row, column, formula: `=${formula}`, value: { kind: "blank" } },
    ] }, { id: "other", name: "Other", cells: [
      { row: 0, column: 3, value: { kind: "string", value: "first" } },
      { row: 1, column: 3, value: { kind: "string", value: "elsewhere" } },
      { row: 2, column: 3, value: { kind: "string", value: "last" } },
    ] }],
  }, {
    own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" },
  }, true);
  expect(book.sheets[0]!.cells.find(cell => cell.formula)!.value).toEqual({ kind, value });
});

it("preserves range concatenation in an explicit array formula", () => {
  const formula = '=CONCATENATE(D1:D3,"!")';
  const book = recalculateWorkbook({ sheets: [{ id: "sheet", name: "Sheet",
    formulaGroups: [{ id: "array", kind: "array", expression: formula,
      range: { startRow: 1, endRow: 1, startColumn: 1, endColumn: 1 } }],
    cells: [
      ...["Hello", " ", "World"].map((value, row) => ({ row, column: 3, value: { kind: "string" as const, value } })),
      { row: 1, column: 1, formula, formulaGroup: "array", value: { kind: "blank" } },
    ],
  }] }, {
    own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" },
  }, true);
  expect(book.sheets[0]!.cells.find(cell => cell.formula)!.value).toEqual({ kind: "string", value: "Hello World!" });
});
