import { expect, it } from "vitest";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits } from "../engine.js";
import { dirtyWorkbook } from "../workbook/updates/recalculation.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// LOOKUP_AND_REFERENCE/ROW_COLUM.xlsx, OFFSET!K47 (zero), K38/K39 (negative).
it.each([
  ["OFFSET(A1,0,0,2,0)", "#REF!", "#VALUE!"],
  ["OFFSET(A1,0,0,0,1)", "#REF!", "#VALUE!"],
  ["SUM(OFFSET(A1,0,0,2,0))", "#REF!", "#VALUE!"],
  ["SUM(OFFSET(A1,0,0,0,1))", "#REF!", "#VALUE!"],
  ["ERROR.TYPE(OFFSET(A1,0,0,2,0))", 4, 3],
  ["ERROR.TYPE(OFFSET(A1,0,0,0,1))", 4, 3],
  ["ERROR.TYPE(SUM(OFFSET(A1,0,0,2,0)))", 4, 3],
  ["ERROR.TYPE(SUM(OFFSET(A1,0,0,0,1)))", 4, 3],
  ["SUM(OFFSET(A1,0,0,2,1))", 30, 30],
  ["SUM(OFFSET(A1,0,0,2.9,1.9))", 30, 30],
  ["SUM(OFFSET(A1:A2,0,0))", 30, 30],
  ["SUM(OFFSET(A1,0,0,-1,1))", "#VALUE!", "#VALUE!"],
  ["SUM(OFFSET(A1,0,0,2,-1))", "#VALUE!", "#VALUE!"],
  ["ERROR.TYPE(SUM(OFFSET(A1,0,0,2,-1)))", 3, 3],
  ["OFFSET(A1,-1,0)", "#REF!", "#REF!"],
  ["OFFSET(A1,0,0,1/0,1)", "#DIV/0!", "#DIV/0!"],
  ["SUM(OFFSET(A1,0,0,2,0.5))", "#VALUE!", "#VALUE!"],
  ["SUM(OFFSET(A1,0,0,2,-0.5))", "#VALUE!", "#VALUE!"],
] as const)("preserves Excel and native semantics for %s", (source, excel, native) => {
  for (const [grammar, expected] of [[excelGrammar, excel], [gnumericGrammar, native]] as const) {
    const position = { sheet: "s", row: 0, column: 1 };
    const parsed = parseExpression(`=${source}`, { grammar, position });
    if (!parsed.ok) throw new Error("Invalid test formula");
    const formula = serializeExpression(parsed.document, gnumericGrammar, false, true);
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, value: { kind: "number", value: 10 } },
      { row: 1, column: 0, value: { kind: "number", value: 20 } },
      { ...position, formula, value: { kind: "blank" } }
    ] }] }, {
      own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
      environment: { env: {}, locale: "C", timezone: "UTC" }
    }, true);
    expect(book.sheets[0]!.cells.find(cell => cell.column === 1)!.value).toEqual({
      kind: typeof expected === "number" ? "number" : "error", value: expected
    });
    const exported = serializeExpression(parsed.document, excelGrammar, false, true);
    if (grammar === excelGrammar) expect(exported).toBe(`=${source}`);
    else expect(exported).toContain("_xlfngnumeric.OFFSET(");
    const reopened = parseExpression(exported, { grammar: excelGrammar, position });
    if (!reopened.ok) throw new Error("Invalid exported formula");
    expect(serializeExpression(reopened.document, gnumericGrammar, false, true)).toBe(formula);
  }
});

it("invalidates imported OFFSET range interiors before their first recalculation", () => {
  const context = {
    own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const book: Workbook = { sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 10 } },
    { row: 1, column: 0, value: { kind: "number", value: 35 } },
    { row: 0, column: 1, formula: "=SUM(EXCEL.OFFSET(A1,0,0,2,1))", formulaDirty: false,
      value: { kind: "number", value: 30 }, cachedResult: { kind: "number", value: 30 } }
  ] }] };
  const dirty = dirtyWorkbook(book, [{ sheet: "s", startRow: 1, endRow: 1, startColumn: 0, endColumn: 0 }], context);
  expect(dirty.sheets[0]!.cells.find(cell => cell.column === 1)!.formulaDirty).toBe(true);
  const result = recalculateWorkbook(dirty, context);
  expect(result.sheets[0]!.cells.find(cell => cell.column === 1)!.cachedResult).toEqual({ kind: "number", value: 45 });
});

it("removes computed OFFSET dependencies when a live dimension becomes zero", () => {
  const context = {
    own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const book: Workbook = { sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 10 } },
    { row: 1, column: 0, value: { kind: "number", value: 20 } },
    { row: 2, column: 0, value: { kind: "number", value: 2 } },
    { row: 0, column: 1, formula: "=SUM(EXCEL.OFFSET(A1,0,0,A3,1))", value: { kind: "blank" } }
  ] }] };
  const first = recalculateWorkbook(book, context, true);
  expect(first.sheets[0]!.cells.find(cell => cell.column === 1)!.cachedResult).toEqual({ kind: "number", value: 30 });
  const updated: Workbook = { ...first, sheets: first.sheets.map(sheet => ({ ...sheet,
    cells: sheet.cells.map(cell => cell.row === 2 ? { ...cell, value: { kind: "number", value: 0 } } : cell)
  })) };
  const second = recalculateWorkbook(dirtyWorkbook(updated,
    [{ sheet: "s", startRow: 2, endRow: 2, startColumn: 0, endColumn: 0 }], context), context);
  expect(second.sheets[0]!.cells.find(cell => cell.column === 1)!.cachedResult).toEqual({ kind: "error", value: "#REF!" });
  const unrelated = dirtyWorkbook(second, [{ sheet: "s", startRow: 1, endRow: 1, startColumn: 0, endColumn: 0 }], context);
  expect(unrelated.sheets[0]!.cells.find(cell => cell.column === 1)!.formulaDirty).toBe(false);
});
