import { expect, it } from "vitest";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { setCellText } from "../workbook/updates/index.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 1000, sheets: 10, operations: 10000 }
};

function workbook(formulas: readonly string[], expression = "=MUNIT(2)*F1"): Workbook {
  return { sheets: [{ id: "s", name: "Source", formulaGroups: [{ id: "a", kind: "array", expression,
    range: { startRow: 0, endRow: 1, startColumn: 0, endColumn: 1 } }], cells: [
    ...formulas.map((formula, row) => ({ row, column: 3, formula, value: { kind: "number" as const, value: 999 } })),
    { row: 0, column: 0, formulaGroup: "a", formula: expression, value: { kind: "number", value: 999 } },
    { row: 0, column: 5, value: { kind: "number", value: 3 } }
  ] }] };
}

it("resolves live array ranges before their anchors and refreshes dependents after an input edit", () => {
  let book = workbook(["=SUM(ANCHORARRAY(A1))", "=ROWS(ANCHORARRAY(A1))", "=COLUMNS(ANCHORARRAY(A1))",
    "=INDEX(MINVERSE(ANCHORARRAY(A1)),2,2)", "=ISREF(ANCHORARRAY(A1))", "=SUM(ANCHORARRAY(INDIRECT(\"A1\")))"]);
  for (const scale of [3, 4]) {
    book = scale === 3 ? recalculateWorkbook(book, context, true) : recalculateWorkbook(setCellText(book,
      { sheet: "s", startRow: 0, endRow: 0, startColumn: 5, endColumn: 5 }, String(scale), context), context);
    expect(book.sheets[0]!.cells.filter(cell => cell.column === 3).map(cell => cell.value)).toEqual([
      { kind: "number", value: scale * 2 }, { kind: "number", value: 2 }, { kind: "number", value: 2 },
      { kind: "number", value: 1 / scale }, { kind: "boolean", value: true }, { kind: "number", value: scale * 2 }
    ]);
  }
});

it.each([
  ["ANCHORARRAY(F1)", "#REF!"], ["ANCHORARRAY(G1)", "#REF!"], ["ANCHORARRAY(B2)", "#REF!"],
  ["ANCHORARRAY(A1:B2)", "#REF!"], ["ANCHORARRAY(1)", "#REF!"], ["ANCHORARRAY(#REF!)", "#REF!"],
  ["ANCHORARRAY(1/0)", "#DIV/0!"], ["ANCHORARRAY()", "#N/A"], ["ANCHORARRAY(A1,A1)", "#N/A"]
])("returns an Excel error for %s", (formula, value) => {
  const result = recalculateWorkbook(workbook([`=${formula}`]), context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value });
});

it.each(["SUM", "ROWS", "COLUMNS", "MINVERSE"])("propagates failed anchors through %s", name => {
  const result = recalculateWorkbook(workbook([`=${name}(ANCHORARRAY(A1))`], "=1/0"), context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#DIV/0!" });
});

it("resolves cross-sheet and named spill anchors", () => {
  const book = workbook([]);
  const result = recalculateWorkbook({ ...book, names: [{ name: "Anchor", expression: "=Source!$A$1" }],
    sheets: [{ id: "d", name: "Dependent", cells: ["=SUM(ANCHORARRAY(Source!A1))", "=SUM(ANCHORARRAY(Anchor))"].map((formula, row) =>
      ({ row, column: 0, formula, value: { kind: "blank" } })) }, ...book.sheets] }, context, true);
  expect(result.sheets[0]!.cells.map(cell => cell.value)).toEqual([{ kind: "number", value: 6 }, { kind: "number", value: 6 }]);
});

it("preserves Excel's ANCHORARRAY namespace through internal formula syntax", () => {
  const position = { sheet: "s", row: 0, column: 3 };
  const parsed = parseExpression("=SUM(_xlfn.ANCHORARRAY(A1))", { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error("Invalid Excel formula");
  const internal = serializeExpression(parsed.document, gnumericGrammar, false);
  expect(internal).toBe("=SUM(ANCHORARRAY(A1))");
  const reparsed = parseExpression(internal, { position });
  if (!reparsed.ok) throw new Error("Invalid internal formula");
  expect(serializeExpression(reparsed.document, excelGrammar, false)).toBe("=SUM(_xlfn.ANCHORARRAY(A1))");
});
