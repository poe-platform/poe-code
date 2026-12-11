import { expect, it } from "vitest";
import reference from "./fixtures/excel-bitwise-reference.json" with { type: "json" };
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";
import { recalculateWorkbook } from "./evaluator.js";

it.each(reference)("matches the independent Excel cache for $cell: $formula", ({ formula, expected }) => {
  const position = { sheet: "s", row: 0, column: 0 };
  const parsed = parseExpression(formula, { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error("Invalid reference formula");
  const internal = serializeExpression(parsed.document, gnumericGrammar, false);
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
    { row: 0, column: 0, formula: internal, value: { kind: "blank" } }
  ] }] }, {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: typeof expected === "number" ? "number" : "error", value: expected });
});
