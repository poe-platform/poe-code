import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { setCellText } from "../workbook/updates/index.js";
import { excelGrammar, gnumericGrammar, odfGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};
const position = { sheet: "s", row: 0, column: 0 };

it.each([
  { grammar: excelGrammar, op: "EXCEL.^", left: true, saved: "=(2^3)^2" },
  { grammar: gnumericGrammar, op: "^", left: false, saved: "=2^(3^2)" },
  { grammar: odfGrammar, op: "^", left: true, saved: "of:=(2^3)^2" }
] as const)("preserves $grammar.id power trees through serialization", ({ grammar, op, left, saved }) => {
  const parsed = parseExpression("2^3^2", { grammar, position });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const literal = (value: number) => ({ kind: "literal", value: { kind: "number", value } });
  expect(parsed.document.root).toMatchObject({
    kind: "binary", op,
    left: left ? { kind: "binary", op, left: literal(2), right: literal(3) } : literal(2),
    right: left ? literal(2) : { kind: "binary", op, left: literal(3), right: literal(2) }
  });
  expect(serializeExpression(parsed.document, grammar, false, true)).toBe(saved);
  for (const target of [excelGrammar, gnumericGrammar, odfGrammar]) {
    const encoded = serializeExpression(parsed.document, target, false, true);
    const reopened = parseExpression(encoded, { grammar: target, position });
    if (!reopened.ok) throw new Error(reopened.diagnostic.message);
    expect(serializeExpression(reopened.document, excelGrammar, false, true)).toBe(left ? "=(2^3)^2" : "=2^(3^2)");
  }
});

// Excel's equal-precedence operators evaluate left to right, including ^:
// https://support.microsoft.com/en-us/office/calculation-operators-and-precedence-in-excel-48be406d-4975-4d31-b2b8-7af9e0e2878a
// The 64/64/512 controls also match recorded LibreOffice 24.2.7.2 results.
it.each([
  ["2^3^2", "(2^3)^2", 64],
  ["(2^3)^2", "(2^3)^2", 64],
  ["2^(3^2)", "2^(3^2)", 512]
] as const)("imports and repeatedly saves the cache-free one-cell formula %s", async (formula, saved, value) => {
  const source = utils.book_new();
  utils.book_append_sheet(source, { A1: { t: "n", f: formula }, "!ref": "A1" }, "Powers");
  let book = await readXlsx(new Uint8Array(write(source, { type: "buffer", bookType: "xlsx" })), context);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "blank" });
  for (let pass = 0; pass < 2; pass++) {
    book = recalculateWorkbook(book, context, true);
    expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value });
    const bytes = await createXlsxWriter("2008")(book, [], context);
    expect(read(bytes).Sheets.Powers!.A1).toMatchObject({ f: saved, t: "n", v: value });
    book = await readXlsx(bytes, context);
  }
});

it("keeps referenced power grouping after edits and OpenFormula/Gnumeric serialization", async () => {
  const source = utils.book_new();
  utils.book_append_sheet(source, {
    A1: { t: "n", v: 2 }, B1: { t: "n", f: "A1^3^2" }, "!ref": "A1:B1"
  }, "Powers");
  let book = await readXlsx(new Uint8Array(write(source, { type: "buffer", bookType: "xlsx" })), context);
  for (const [input, expected] of [[2, 64], [4, 4096]] as const) {
    book = setCellText(book, { sheet: book.sheets[0]!.id, startRow: 0, endRow: 0,
      startColumn: 0, endColumn: 0 }, String(input), context);
    for (const grammar of [gnumericGrammar, odfGrammar]) {
      book = recalculateWorkbook(book, context, true);
      const sheet = book.sheets[0]!, cell = sheet.cells.find(cell => cell.column === 1)!;
      expect(cell.value).toEqual({ kind: "number", value: expected });
      const position = { sheet: sheet.id, row: 0, column: 1 };
      const parsed = parseExpression(cell.formula!, { position });
      if (!parsed.ok) throw new Error(parsed.diagnostic.message);
      const encoded = serializeExpression(parsed.document, grammar, false, true);
      const reopened = parseExpression(encoded, { grammar, position });
      if (!reopened.ok) throw new Error(reopened.diagnostic.message);
      expect(serializeExpression(reopened.document, excelGrammar, false, true)).toBe("=(A1^3)^2");
      book = { ...book, sheets: [{ ...sheet, cells: sheet.cells.map(other => other === cell
        ? { ...cell, formula: serializeExpression(reopened.document, gnumericGrammar, false, true) } : other) }] };
      const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
      expect(read(bytes).Sheets.Powers!.B1).toMatchObject({ f: "(A1^3)^2", t: "n", v: expected });
      book = await readXlsx(bytes, context);
    }
  }
});

it.each([
  ["-2^2", 4], ["-(2^2)", -4], ["2^-2", 0.25],
  ["2^3%", Math.pow(2, 0.03)], ["2^3*2", 16], ["2*3^2", 18],
  ["2^3+2", 10], ["2^3^2%", Math.pow(8, 0.02)]
] as const)("retains Excel unary, percent and arithmetic precedence for %s", (source, expected) => {
  const parsed = parseExpression(source, { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [{
    row: 0, column: 0, value: { kind: "blank" },
    formula: serializeExpression(parsed.document, gnumericGrammar, false, true)
  }] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expect.closeTo(expected, 12) });
});
