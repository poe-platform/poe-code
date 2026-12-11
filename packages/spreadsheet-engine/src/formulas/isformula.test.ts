import { expect, it } from "vitest";
import type { CellValue } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 2, operations: 1000, workbookWork: 100000 }
};
const position = { sheet: "s", row: 0, column: 2 };

function importFormula(source: string) {
  const parsed = parseExpression(source, { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  return serializeExpression(parsed.document, gnumericGrammar, false);
}

function calculate(source: string) {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, value: { kind: "error" as const, value: "#N/A" } },
    { row: 1, column: 0, value: { kind: "blank" as const }, formula: "=NA()" },
    { row: 0, column: 2, value: { kind: "blank" as const }, formula: importFormula(source) }
  ] }, { id: "remote", name: "Remote", cells: [
    { row: 0, column: 0, value: { kind: "blank" as const }, formula: "=1/0" }
  ] }] }, context, true);
  return book.sheets[0]!.cells.find(cell => cell.row === 0 && cell.column === 2)!.value;
}

it.each<[string, CellValue]>([
  ["ISFORMULA(A1)", { kind: "boolean", value: false }],
  ["ISFORMULA(A2)", { kind: "boolean", value: true }],
  ["ISFORMULA(A3)", { kind: "boolean", value: false }],
  ["ISFORMULA(C1)", { kind: "boolean", value: true }],
  ["INDEX(ISFORMULA(Remote!A1:A2),1,1)", { kind: "boolean", value: true }],
  ["INDEX(ISFORMULA(Remote!A1:A2),2,1)", { kind: "boolean", value: false }],
  ["INDEX(ISFORMULA(A1:A2),1,1)", { kind: "boolean", value: false }],
  ["INDEX(ISFORMULA(A1:A2),2,1)", { kind: "boolean", value: true }],
  ["ISFORMULA(S:Remote!A1)", { kind: "error", value: "#REF!" }]
])("inspects formula metadata without evaluating %s", (formula, expected) => {
  expect(calculate(formula)).toEqual(expected);
});

it("keeps explicitly native multi-cell rejection across Excel import and export", () => {
  const source = "=_xlfngnumeric.ISFORMULA(A1:A2)";
  expect(calculate(source)).toEqual({ kind: "error", value: "#REF!" });
  for (const formula of [source, "=_xlfn.ISFORMULA(A1:A2)"]) {
    const parsed = parseExpression(importFormula(formula), { position });
    if (!parsed.ok) throw new Error(parsed.diagnostic.message);
    expect(serializeExpression(parsed.document, excelGrammar, false)).toBe(formula);
  }
});

it("rejects oversized reference arrays before allocating their Boolean values", () => {
  expect(() => calculate("ROWS(ISFORMULA(A1:B101))")).toThrow("calculation array limit exceeded");
});
