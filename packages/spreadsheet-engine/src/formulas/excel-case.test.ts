import { expect, it } from "vitest";
import { read, utils, write, type CellObject } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";
import { recalculateWorkbook } from "./evaluator.js";
import { caseByteText } from "./functions/byte-case.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel caches from IronCalc UPPER_LOWER_issue_1823.xlsx at cbb40012a4e3a69a989058ce0e24e17438668522
// (Apache-2.0). UnicodeData simple case fields independently corroborate the mappings.
const cases = [
  ['UPPER("straße")', "STRAßE", "STRASSE"],
  ['UPPER("\ufb01x")', "\ufb01X", "FIX"],
  ['UPPER("\u0149")', "\u0149", "\u02bcN"],
  ['LEN(UPPER("ß"))', 1, 2],
  ['LOWER("A\u0130B")', "aib", "ai\u0307b"],
  ['LEN(LOWER("\u0130"))', 1, 2],
  ['UPPER("ǆ")', "Ǆ", "Ǆ"],
  ['UPPER("hello world")', "HELLO WORLD", "HELLO WORLD"],
  ['LOWER("HELLO WORLD")', "hello world", "hello world"],
  ['LOWER("ΑΣ")', "ας", "ας"],
  ['LOWER("ΑΣΑ")', "ασα", "ασα"],
  ["LOWER(123)", "123", "123"],
  ['PROPER("straße")', "Straße", "Straße"],
  ['PROPER("xİ")', "Xi", "Xi"],
  ['UPPER("")', "", ""]
] as const;

it.each(cases)("preserves Excel and native casing for %s", (formula, excel, native) => {
  for (const [grammar, expected] of [[excelGrammar, excel], [gnumericGrammar, native]] as const) {
    const parsed = parseExpression("=" + formula, { grammar, position: { sheet: "s", row: 0, column: 0 } });
    if (!parsed.ok) throw new Error("Invalid test formula");
    expect(serializeExpression(parsed.document, grammar, false)).toBe("=" + formula);
    const book = { sheets: [{ id: "s", name: "Checks", cells: [{ row: 0, column: 0,
      formula: serializeExpression(parsed.document, gnumericGrammar, false), value: { kind: "blank" as const }
    }] }] };
    expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[0]!.value).toEqual({
      kind: typeof expected === "number" ? "number" : "string", value: expected
    });
  }
});

it("round-trips live Excel case formulas with exact strings and numeric LEN caches", async () => {
  let source = utils.book_new();
  const sheet = utils.aoa_to_sheet([["straße"], ["AİB"]]);
  const expected: CellObject[] = cases.map(([f, v]) => ({ f, t: typeof v === "number" ? "n" : "s", v }));
  expected.push({ f: "UPPER(A1)", t: "s", v: "STRAßE" }, { f: "LOWER(A2)", t: "s", v: "aib" });
  expected.push({ f: '_xlfngnumeric.UPPER("straße")', t: "s", v: "STRASSE" },
    { f: '_xlfngnumeric.LOWER("İ")', t: "s", v: "i\u0307" });
  for (const [row, cell] of expected.entries()) sheet[`B${row + 1}`] = { ...cell };
  sheet["!ref"] = `A1:B${expected.length}`;
  utils.book_append_sheet(source, sheet, "Checks");
  for (let pass = 0; pass < 2; pass++) {
    for (const cell of Object.values(source.Sheets.Checks!)) if (cell.f) delete cell.v;
    const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
    const imported = await readXlsx(input, context);
    const output = await createXlsxWriter("2008")(recalculateWorkbook(imported, context, true), [], context);
    source = read(output, { xlfn: true });
    for (const [row, cell] of expected.entries()) expect(source.Sheets.Checks![`B${row + 1}`]).toMatchObject(cell);
    expect(source.Sheets.Checks!.A1).toMatchObject({ t: "s", v: "straße" });
    expect(source.Sheets.Checks!.A2).toMatchObject({ t: "s", v: "AİB" });
  }
});

it("bounds Excel casing output and cooperates during transformation", () => {
  const input = new TextEncoder().encode("ȿ"); // Its uppercase U+2C7E grows from two UTF-8 bytes to three.
  expect(() => caseByteText(input, true, 2, () => {}, true)).toThrow("text limit");
  expect(caseByteText(input, true, 3, () => {}, true)).toEqual(new TextEncoder().encode("Ȿ"));
  let work = 0;
  expect(() => caseByteText(new Uint8Array(100).fill(65), false, 100, () => {
    if (++work === 130) throw new Error("case cancellation");
  }, true)).toThrow("case cancellation");
  expect(work).toBe(130);
});
