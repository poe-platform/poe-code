import { expect, it } from "vitest";
import type { Cell, CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits } from "../engine.js";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

function database(criteria: Cell[], formula = "=DCOUNT(A1:B3,2,D1:D2)"): Workbook {
  return { sheets: [{ id: "s", name: "Data", cells: [
    { row: 0, column: 0, value: { kind: "string", value: "Region" } },
    { row: 0, column: 1, value: { kind: "string", value: "Amount" } },
    { row: 1, column: 0, value: { kind: "string", value: "East" } },
    { row: 1, column: 1, value: { kind: "number", value: 10 } },
    { row: 2, column: 0, value: { kind: "string", value: "West" } },
    { row: 2, column: 1, value: { kind: "number", value: 20 } },
    ...criteria,
    { row: 0, column: 5, formula, value: { kind: "blank" } }
  ] }] };
}

for (const header of [{ kind: "blank" }, { kind: "string", value: "Calculated" }] as const) {
  it.each([
    ['="East"', 0], ["=TRUE()", 2], ["=FALSE()", 0],
    ['=A2="West"', 1], ["=$B2>15", 1], ["=B$2>15", 0], ["=$B$2=10", 2],
    ["=1/0", 0]
  ] as const)(`evaluates %s under a ${header.kind} criteria header`, (formula, expected) => {
    for (const name of ["DCOUNT", "DCOUNTA"]) {
      const result = recalculateWorkbook(database([
        { row: 0, column: 3, value: header },
        { row: 1, column: 3, formula, value: { kind: "blank" } }
      ], `=${name}(A1:B3,2,D1:D2)`), context, true);
      expect(result.sheets[0]!.cells.find(cell => cell.column === 5)!.value)
        .toEqual({ kind: "number", value: expected });
    }
  });
}

it("keeps ordinary named-header criteria", () => {
  const result = recalculateWorkbook(database([
    { row: 0, column: 3, value: { kind: "string", value: "Region" } },
    { row: 1, column: 3, formula: '="East"', value: { kind: "blank" } }
  ]), context, true);
  expect(result.sheets[0]!.cells.find(cell => cell.column === 5)!.value).toEqual({ kind: "number", value: 1 });
});

it("combines calculated and named criteria with AND across columns and OR across rows", () => {
  const result = recalculateWorkbook(database([
    { row: 0, column: 4, value: { kind: "string", value: "Region" } },
    { row: 1, column: 3, formula: "=B2>15", value: { kind: "blank" } },
    { row: 1, column: 4, value: { kind: "string", value: "East" } },
    { row: 2, column: 3, formula: "=B2>15", value: { kind: "blank" } },
    { row: 2, column: 4, value: { kind: "string", value: "West" } }
  ], "=DSUM(A1:B3,2,D1:E3)"), context, true);
  expect(result.sheets[0]!.cells.find(cell => cell.column === 5)!.value).toEqual({ kind: "number", value: 20 });
});

it("shifts each criterion from its own location without changing its formula or cached value", () => {
  const book = database([], "=DSUM(A1:B3,2,Criteria!D10:D11)");
  const formula = '=Data!$B2>Criteria!$A$1';
  const result = recalculateWorkbook({ sheets: [...book.sheets, { id: "c", name: "Criteria", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 15 } },
    { row: 10, column: 3, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells.find(cell => cell.column === 5)!.value).toEqual({ kind: "number", value: 20 });
  expect(result.sheets[1]!.cells.find(cell => cell.formula)).toMatchObject({
    formula, value: { kind: "boolean", value: false }, cachedResult: { kind: "boolean", value: false }
  });
});

it("tracks shifted dependencies outside the database when a later record changes", () => {
  const book = recalculateWorkbook(database([
    { row: 1, column: 3, formula: "=H2>15", value: { kind: "blank" } },
    { row: 1, column: 7, value: { kind: "number", value: 10 } },
    { row: 2, column: 7, value: { kind: "number", value: 20 } }
  ]), context, true);
  const changed: Workbook = { ...book, sheets: [{ ...book.sheets[0]!, cells: book.sheets[0]!.cells.map(cell =>
    cell.row === 2 && cell.column === 7 ? { ...cell, value: { kind: "number", value: 5 } } : cell)
  }] };
  const result = recalculateWorkbook(changed, context, false, undefined, {
    changed: { sheet: "s", row: 2, column: 7 }, target: { sheet: "s", row: 0, column: 5 }
  });
  expect(result.sheets[0]!.cells.find(cell => cell.column === 5)!.value).toEqual({ kind: "number", value: 0 });
});

it.each<[string, CellValue]>([
  ["DGET", { kind: "number", value: 20 }], ["DPRODUCT", { kind: "number", value: 20 }],
  ["DAVERAGE", { kind: "number", value: 20 }], ["DMAX", { kind: "number", value: 20 }],
  ["DMIN", { kind: "number", value: 20 }]
])("applies calculated criteria to %s", (name, value) => {
  const result = recalculateWorkbook(database([
    { row: 1, column: 3, formula: "=B2>15", value: { kind: "blank" } }
  ], `=${name}(A1:B3,2,D1:D2)`), context, true);
  expect(result.sheets[0]!.cells.find(cell => cell.column === 5)!.value).toEqual(value);
});
