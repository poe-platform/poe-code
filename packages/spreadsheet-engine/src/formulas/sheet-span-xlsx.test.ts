import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar, odfGrammar, sylkGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const position = { sheet: "Summary", row: 0, column: 1 };
const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each([
  ["'Alpha':'Beta'!A1", "Alpha:Beta!A1"],
  ["'Alpha':'Beta'!$A$1:B2", "Alpha:Beta!$A$1:B2"],
  ["'_Alpha.1':'Beta_2'!A1", "_Alpha.1:Beta_2!A1"],
  ["'First sheet':'Last sheet'!A1", "'First sheet':'Last sheet'!A1"],
  ["'O''Brien':'Last sheet'!A1", "'O''Brien':'Last sheet'!A1"],
  ["'A1':'B2'!A1", "'A1':'B2'!A1"],
  ["'001':'002'!A1", "'001':'002'!A1"],
  ["'Alpha':'Last sheet'!A1", "Alpha:'Last sheet'!A1"],
  ["'Alpha'!A1", "'Alpha'!A1"]
])("serializes Excel sheet references with required escaping: %s", (reference, expected) => {
  const parsed = parseExpression(`=SUM(${reference})`, { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const exported = serializeExpression(parsed.document, excelGrammar, false);
  expect(exported).toBe(`=SUM(${expected})`);
  const reparsed = parseExpression(exported, { grammar: excelGrammar, position });
  if (!reparsed.ok) throw new Error(reparsed.diagnostic.message);
  expect(serializeExpression(reparsed.document, gnumericGrammar, false))
    .toBe(serializeExpression(parsed.document, gnumericGrammar, false));
});

it.each([
  [gnumericGrammar, "=SUM('Alpha':'Beta'!A1)"],
  [odfGrammar, "of:=SUM([$'Alpha'.A1:$'Beta'.A1])"],
  [sylkGrammar, "=SUM('Alpha':'Beta'!RC[-1])"]
] as const)("retains $id sheet span spelling outside Excel", (grammar, expected) => {
  const parsed = parseExpression("=SUM(Alpha:Beta!A1)", { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  expect(serializeExpression(parsed.document, grammar, false)).toBe(expected);
});

// LibreOffice 24.2.7.2 recalculates the unquoted span to 33/66 (42/84
// after editing Alpha!A1), but separately quoted simple endpoints yield #NAME?.
it.each([11, 20])("keeps live interoperable spans through cache-free XLSX export (Alpha!A1=%i)", async value => {
  const source = utils.book_new();
  utils.book_append_sheet(source, utils.aoa_to_sheet([[11]]), "Alpha");
  utils.book_append_sheet(source, utils.aoa_to_sheet([[22]]), "Beta");
  utils.book_append_sheet(source, {
    B1: { t: "n", f: "SUM(Alpha:Beta!A1)" }, C1: { t: "n", f: "B1*2" }, "!ref": "B1:C1"
  }, "Summary");
  let book = await readXlsx(new Uint8Array(write(source, { type: "buffer", bookType: "xlsx" })), context);
  book = { ...book, sheets: book.sheets.map((sheet, index) => index === 0 ? {
    ...sheet, cells: sheet.cells.map(cell => ({ ...cell, value: { kind: "number" as const, value } }))
  } : sheet) };
  for (let pass = 0; pass < 2; pass++) {
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(bytes);
    expect(saved.Sheets.Summary!.B1).toMatchObject({ f: "SUM(Alpha:Beta!A1)", t: "n", v: value + 22 });
    expect(saved.Sheets.Summary!.C1).toMatchObject({ f: "B1*2", t: "n", v: (value + 22) * 2 });
    // Force a real recalculation from serialized formulas on the next pass.
    for (const cell of [saved.Sheets.Summary!.B1!, saved.Sheets.Summary!.C1!]) delete cell.v;
    book = await readXlsx(new Uint8Array(write(saved, { type: "buffer", bookType: "xlsx" })), context);
    expect(book.sheets[2]!.cells.map(cell => cell.value)).toEqual([{ kind: "blank" }, { kind: "blank" }]);
  }
});
