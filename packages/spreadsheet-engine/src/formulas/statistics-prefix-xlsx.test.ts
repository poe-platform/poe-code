import { readFileSync } from "node:fs";
import { read, utils, write } from "@e965/xlsx";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { gnumericGrammar, odfGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};
const fixtures = new URL("./fixtures/statistics-prefix-xlsx/", import.meta.url);

it.each([
  ["rankavg", "RANK.AVG", 2.5],
  ["covariance", "COVARIANCE.S", 3]
] as const)("retains the cache-free %s name-only repair and external recalculation controls", async (name, formula, value) => {
  // Recorded LibreOffice 24.2.7.2 results, 2026-12-15; no native process in tests.
  // Original and repaired inputs calculate correctly; the bare exported name gives #NAME?.
  for (const role of ["original", "exported", "name-repaired"]) {
    const bytes = readFileSync(new URL(`${name}-${role}.xlsx`, fixtures));
    const book = await readXlsx(bytes, context);
    const cells = book.sheets[0]!.cells.filter(cell => cell.formula);
    expect(cells).toHaveLength(1);
    expect(cells[0]!.value).toEqual({ kind: "blank" });
    const input = read(bytes, { xlfn: true, sheetStubs: true });
    expect(input.Sheets[input.SheetNames[0]!]!.A1!.f?.startsWith(
      `${role === "exported" ? "" : "_xlfn."}${formula}(`
    )).toBe(true);
    const output = read(readFileSync(new URL(`${name}-${role}-libreoffice.xlsx`, fixtures)), { xlfn: true });
    expect(output.Sheets[output.SheetNames[0]!]!.A1).toMatchObject(role === "exported"
      ? { t: "e", v: 29 } : { t: "n", v: value, f: expect.stringContaining(`_xlfn.${formula}(`) });
  }
  const bare = readZipArchiveEntries(readFileSync(new URL(`${name}-exported.xlsx`, fixtures)));
  const repaired = readZipArchiveEntries(readFileSync(new URL(`${name}-name-repaired.xlsx`, fixtures)));
  expect([...repaired.keys()]).toEqual([...bare.keys()]);
  for (const [member, bytes] of bare) {
    if (member === "xl/worksheets/sheet1.xml") {
      expect(new TextDecoder().decode(repaired.get(member))).toBe(
        new TextDecoder().decode(bytes).replace(`>${formula}(`, `>_xlfn.${formula}(`)
      );
    } else expect(repaired.get(member), member).toEqual(bytes);
  }
});

it.each(["imported", "authored"])("exports %s statistical formulas with exact XLSX names, arguments and caches", async origin => {
  const cases = [
    ["RANK.AVG(2,{1;2;2;4},0)", 2.5],
    ["RANK.AVG(2,{1;2;2;4},1)", 2.5],
    ["RANK.AVG(2,{1;2;2;4;5},0)", 3.5],
    ["RANK.AVG(2,{1;2;2;4;5},1)", 2.5],
    ["RANK.AVG(4,{1;2;2;4},0)", 1],
    ["RANK.AVG(4,{1;2;2;4},1)", 4],
    ["RANK.AVG(3,{1;2;2;4},0)", "#N/A"],
    ["RANK.AVG(3,{1;2;2;4},1)", "#N/A"],
    ["RANK.EQ(2,{1;2;2;4},0)", 2],
    ["RANK.EQ(2,{1;2;2;4},1)", 2],
    ["RANK.EQ(3,{1;2;2;4},0)", "#N/A"],
    ["COVARIANCE.S({1;2;3},{2;4;8})", 3],
    ["COVARIANCE.S({1;2;3},{3;6;9})", 3],
    ["COVARIANCE.P({1;2;3},{2;4;8})", 2]
  ] as const;
  const sheet = utils.aoa_to_sheet([]);
  for (const [row, [formula]] of cases.entries()) sheet[`A${row + 1}`] = { t: "n", f: `_xlfn.${formula}` };
  sheet["!ref"] = `A1:A${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  let book: Workbook = origin === "imported"
    ? await readXlsx(new Uint8Array(write(source, { type: "buffer", bookType: "xlsx" })), context)
    : { sheets: [{ id: "s", name: "Checks", cells: cases.map(([formula], row) => ({
      row, column: 0,
      formula: `=${formula.replace("RANK.EQ(", "RANK(").replace("COVARIANCE.P(", "COVAR(")}`,
      value: { kind: "blank" }
    })) }] };
  for (let pass = 0; pass < 3; pass++) {
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    // xlfn:true is essential: stripping prefixes masks this bug behind correct caches.
    const saved = read(bytes, { xlfn: true }).Sheets.Checks!;
    for (const [row, [formula, value]] of cases.entries()) {
      expect(saved[`A${row + 1}`], formula).toMatchObject({
        f: `_xlfn.${formula}`, ...(value === "#N/A" ? { t: "e", v: 42 } : { t: "n", v: value })
      });
    }
    book = await readXlsx(bytes, context);
    if (pass === 1) {
      // Exercise the existing OpenFormula names before the third XLSX export.
      book = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell => {
        if (!cell.formula) return cell;
        const position = { sheet: sheet.id, row: cell.row, column: cell.column };
        const internal = parseExpression(cell.formula, { grammar: gnumericGrammar, position });
        if (!internal.ok) throw new Error(internal.diagnostic.message);
        const odf = serializeExpression(internal.document, odfGrammar, false);
        if (cell.row === 0) expect(odf).toContain("COM.MICROSOFT.RANK.AVG(");
        const parsed = parseExpression(odf, { grammar: odfGrammar, position });
        if (!parsed.ok) throw new Error(parsed.diagnostic.message);
        return { ...cell, formula: serializeExpression(parsed.document, gnumericGrammar, false) };
      }) })) };
    }
  }
});
