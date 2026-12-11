import { readFile } from "node:fs/promises";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar, odfGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { rewriteReferences } from "./rewriting.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};
const position = { sheet: "Sheet1", row: 0, column: 0 };

it.each(["=Sheet2!#REF!", "='Other Sheet'!#REF!", "='O''Brien'!#REF!"])(
  "preserves the deleted reference and its qualifier in %s", source => {
    const parsed = parseExpression(source, { position, grammar: excelGrammar });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error(parsed.diagnostic.message);
    expect(serializeExpression(parsed.document)).toBe(source);
    expect(rewriteReferences(parsed.document, { translation: "copy", position: { ...position, row: 10, column: 10 } })).toBe(source);
    const internal = serializeExpression(parsed.document, gnumericGrammar, false);
    const reparsed = parseExpression(internal, { position });
    expect(reparsed.ok).toBe(true);
    if (!reparsed.ok) throw new Error(reparsed.diagnostic.message);
    expect(serializeExpression(reparsed.document, excelGrammar, false)).toBe(
      source === "=Sheet2!#REF!" ? "='Sheet2'!#REF!" : source
    );
    expect(serializeExpression(parsed.document, odfGrammar, false)).toBe("of:=[#REF!]");
  }
);

// Independent Excel caches: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/SHEET_REFERENCE_DELETED.xlsx (Apache-2.0), Sheet1!B2:B15.
it.each(["2006", "2008"] as const)("recalculates deleted sheet references and bare controls through XLSX %s", async version => {
  const input = await readFile(new URL("./fixtures/sheet-reference-deleted.xlsx", import.meta.url));
  const reference = read(input, { xlfn: true });
  const sheet = reference.Sheets.Sheet1!;
  const expected = Array.from({ length: 14 }, (_, index) => {
    const address = `B${index + 2}`;
    const { f, t, v, w } = sheet[address]!;
    return { address, f, t, v, w };
  });
  // Remove every cached formula value so the reference caches cannot mask a failure.
  for (const { address } of expected) sheet[address] = { t: "n", f: sheet[address]!.f };
  let book = await readXlsx(write(reference, { type: "buffer", bookType: "xlsx" }), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).every(cell => cell.value.kind === "blank")).toBe(true);
  for (let pass = 0; pass < 2; pass++) {
    book = recalculateWorkbook(book, context, true);
    const output = await createXlsxWriter(version)(book, [], context);
    const saved = read(output, { xlfn: true }).Sheets.Sheet1!;
    expect(saved["!ref"]).toBe(sheet["!ref"]);
    for (const { address, f, t, v, w } of expected) {
      expect(saved[address], address).toMatchObject({
        f: f!.split("Sheet2!").join("'Sheet2'!"), t, v, ...(t === "e" ? { w } : {})
      });
    }
    book = await readXlsx(output, context);
    for (const { address, t, v, w } of expected) {
      const { r, c } = utils.decode_cell(address);
      expect(book.sheets[0]!.cells.find(cell => cell.row === r && cell.column === c)!.cachedResult).toEqual(
        { kind: t === "e" ? "error" : t === "b" ? "boolean" : t === "n" ? "number" : "string", value: t === "e" ? w : v }
      );
    }
  }
});

it.each(["=Sheet2!#REF!x", "=Sheet2!#REF", "=Sheet2!#VALUE!"])("rejects malformed deleted references: %s", source => {
  expect(parseExpression(source, { position, grammar: excelGrammar }).ok).toBe(false);
});

it("preserves array dimensions and typed caches when IFERROR handles a qualified deleted reference", async () => {
  const source = utils.book_new();
  const sheet = utils.aoa_to_sheet([[0, 0], [0, 0]]);
  utils.sheet_set_array_formula(sheet, "A1:B2", "IFERROR(Sheet2!#REF!,{1,2;3,4})");
  utils.book_append_sheet(source, sheet, "Sheet1");
  utils.book_append_sheet(source, utils.aoa_to_sheet([]), "Sheet2");
  const book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  const calculated = recalculateWorkbook(book, context, true);
  expect(calculated.sheets[0]!.formulaGroups).toEqual(book.sheets[0]!.formulaGroups);
  const output = await createXlsxWriter("2008")(calculated, [], context);
  const saved = read(output).Sheets.Sheet1!;
  expect(saved.A1!.f).toBe("IFERROR('Sheet2'!#REF!,{1,2;3,4})");
  for (const [index, address] of ["A1", "B1", "A2", "B2"].entries())
    expect(saved[address]).toMatchObject({ t: "n", v: index + 1, F: "A1:B2" });
  const reloaded = await readXlsx(output, context);
  expect(reloaded.sheets[0]!.formulaGroups).toEqual(book.sheets[0]!.formulaGroups);
  expect(recalculateWorkbook(reloaded, context, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual(calculated.sheets[0]!.cells.map(cell => cell.value));
});
