import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it("retains standard modern function names and caches through repeated XLSX exports", async () => {
  // Recorded LibreOffice 24.2.7.2 results from cache-free, standard-prefixed input.
  const cases = [
    ["_xlfn.IFS(FALSE,1,TRUE,7)", "n", 7],
    ["_xlfn.SWITCH(2,1,3,2,5,9)", "n", 5],
    ['_xlfn.CONCAT("a","🧪")', "s", "a🧪"],
    ['_xlfn.TEXTJOIN("|",TRUE,"a","","b")', "s", "a|b"],
    ["_xlfn.IFNA(NA(),11)", "n", 11],
    ["_xlfn.XOR(TRUE,FALSE)", "b", true],
    ["_xlfn.UNICHAR(128300)", "s", "🔬"],
    ['_xlfn.UNICODE("🧪")', "n", 129514],
    ['_xlfn.NUMBERVALUE("1.234,5",",",".")', "n", 1234.5],
    ["_xlfn.ISFORMULA(A1)", "b", true],
    ["_xlfn.CEILING.MATH(-2.5,2)", "n", -2],
    ["_xlfn.FLOOR.MATH(-2.5,2)", "n", -4],
    ["_xlfn.AGGREGATE(9,6,1,2,3)", "n", 6],
    ['_xlfn.ARABIC("MCMXCIV")', "n", 1994],
    ['_xlfn.BASE(31,16,4)', "s", "001F"],
    ['_xlfn.DECIMAL("001F",16)', "n", 31]
  ] as const;
  const sheet = utils.aoa_to_sheet([]);
  for (const [row, [f]] of cases.entries()) sheet[`A${row + 1}`] = { t: "n", f };
  sheet["!ref"] = `A1:A${cases.length}`;
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, "Modern");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (let pass = 0; pass < 2; pass++) {
    const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    // xlfn retains the actual consumer-facing names instead of hiding lost prefixes.
    const saved = read(output, { xlfn: true }).Sheets.Modern!;
    for (const [row, [f, t, v]] of cases.entries()) {
      expect.soft(saved[`A${row + 1}`], f).toMatchObject({ f, t, v });
    }
    book = await readXlsx(output, context);
  }
});

it.each(["imported", "authored"])("exports %s IFNA with its prefix, typed caches and live dependents", async origin => {
  const cases = [
    ["NA()", "e", 42],
    ["IFNA(A1,7)", "n", 7],
    ["B1*2", "n", 14],
    ["IFERROR(A1,9)", "n", 9],
    ["IFNA(3,7)", "n", 3],
    ["IFNA(1/0,7)", "e", 7],
    ["F1*2", "e", 7]
  ] as const;
  let book: Workbook;
  if (origin === "imported") {
    const sheet = utils.aoa_to_sheet([]);
    for (const [column, [formula]] of cases.entries()) {
      const f = formula.startsWith("IFNA(") ? `_xlfn.${formula}` : formula;
      sheet[utils.encode_cell({ r: 0, c: column })] = { t: "n", f };
    }
    sheet["!ref"] = "A1:G1";
    const source = utils.book_new();
    utils.book_append_sheet(source, sheet, "Checks");
    book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  } else {
    book = { sheets: [{ id: "s", name: "Checks", cells: cases.map(([formula], column) => ({
      row: 0, column, formula: `=${formula}`, value: { kind: "blank" }
    })) }] };
  }
  for (let pass = 0; pass < 2; pass++) {
    const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(output, { xlfn: true }).Sheets.Checks!;
    for (const [column, [formula, t, v]] of cases.entries()) {
      const f = formula.startsWith("IFNA(") ? `_xlfn.${formula}` : formula;
      expect(saved[utils.encode_cell({ r: 0, c: column })]).toMatchObject({ f, t, v });
    }
    book = await readXlsx(output, context);
  }
});
