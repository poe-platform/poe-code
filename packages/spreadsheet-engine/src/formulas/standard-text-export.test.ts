import { read, utils, write } from "@e965/xlsx";
import { readText } from "@poe-code/spreadsheet-format-csv/text";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }, inputFilename: "text.csv"
};
const formulas = [
  "LEFT(A2,3)", "RIGHT(A2,2)", "MID(A2,2,3)", 'REPLACE(A2,2,2,"XY")',
  'FIND("b",A2)', 'SEARCH("B",A2)', 'SUBSTITUTE(A2,"ab","Q")', "LOWER(A2)",
  "UPPER(A2)", 'EXACT(A2,"abCabc")', "CHAR(65)", "LEN(A2)"
];

// Explicit value vectors corroborated by native Gnumeric 1.12.56 and
// LibreOffice 24.2.7.2 after clearing formula caches in standard-name XLSX files.
it.each([
  ["abCabc", ["abC", "bc", "bCa", "aXYabc", 2, 2, "QCQc", "abcabc", "ABCABC", true, "A", 6]],
  ["abC🧪abć", ["abC", "bć", "bC🧪", "aXY🧪abć", 2, 2, "QC🧪Qć", "abc🧪abć", "ABC🧪ABĆ", false, "A", 7]]
] as const)("exports interoperable live text formulas from CSV and XLSX for %s", async (input, expected) => {
  const headers = ["source", ...formulas.map(formula => formula.slice(0, formula.indexOf("(")))];
  const csv = [headers, [input, ...formulas.map(formula => "=" + formula)]]
    .map(row => row.map(value => '"' + value.split('"').join('""') + '"').join(",")).join("\r\n") + "\r\n";
  const native = await readText(new TextEncoder().encode(csv), context);
  const direct = utils.book_new();
  const sheet = utils.aoa_to_sheet([headers, [input]]);
  for (const [index, formula] of formulas.entries()) sheet[utils.encode_cell({ r: 1, c: index + 1 })] = { t: "n", f: formula };
  sheet["!ref"] = "A1:M2";
  utils.book_append_sheet(direct, sheet, "Text");
  const control = await readXlsx(write(direct, { type: "buffer", bookType: "xlsx" }), context);

  for (let book of [native, control]) {
    for (let pass = 0; pass < 2; pass++) {
      const calculated = recalculateWorkbook(book, context, true);
      expect(calculated.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value)).toEqual(
        expected.map(value => ({ kind: typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : "string", value }))
      );
      const exported = read(await createXlsxWriter("2008")(calculated, [], context), { xlfn: true });
      const saved = exported.Sheets[exported.SheetNames[0]!]!;
      expect(saved.A2).toMatchObject({ t: "s", v: input });
      for (const [index, value] of headers.entries()) expect(saved[utils.encode_cell({ r: 0, c: index })]).toMatchObject({ t: "s", v: value });
      for (const [index, formula] of formulas.entries()) {
        const cell = saved[utils.encode_cell({ r: 1, c: index + 1 })]!;
        const value = expected[index];
        expect(cell).toMatchObject({ f: formula, v: value,
          t: typeof value === "number" ? "n" : typeof value === "boolean" ? "b" : "s" });
        delete cell.v;
      }
      book = await readXlsx(write(exported, { type: "buffer", bookType: "xlsx" }), context);
      const uncached = book.sheets[0]!.cells.filter(cell => cell.formula);
      expect(uncached).toHaveLength(formulas.length);
      expect(uncached.every(cell => cell.value.kind === "blank")).toBe(true);
    }
  }
});

it.each([
  ['CONCAT(_xlfngnumeric.CHAR({72,105}))', '_xlfn.CONCAT(CHAR({72,105}))', "H", "Hi"],
  ['_xlfngnumeric.UPPER("straße")', 'UPPER("straße")', "STRASSE", "STRAßE"],
  ['_xlfngnumeric.LOWER("İ")', 'LOWER("İ")', "i\u0307", "i"],
  ['_xlfngnumeric.SUBSTITUTE("a-b-c","-","+",TRUE)', 'SUBSTITUTE("a-b-c","-","+",TRUE)', "a+b-c", "#VALUE!"],
  ['_xlfngnumeric.SUBSTITUTE("a-b-c","","+",TRUE)', 'SUBSTITUTE("a-b-c","","+",TRUE)', "a-b-c", "#VALUE!"]
])("imports legacy %s with native evaluation and exports its standard identity", async (formula, exported, nativeValue, excelValue) => {
  const source = utils.book_new();
  utils.book_append_sheet(source, { A1: { t: "n", f: formula }, "!ref": "A1" }, "Text");
  const book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  const calculated = recalculateWorkbook(book, context, true);
  expect(calculated.sheets[0]!.cells[0]!.value).toEqual({ kind: "string", value: nativeValue });
  const output = await createXlsxWriter("2008")(calculated, [], context);
  expect(read(output, { xlfn: true }).Sheets.Text!.A1).toMatchObject({ f: exported, t: "s", v: nativeValue });
  const reopened = await readXlsx(output, context);
  expect(recalculateWorkbook(reopened, context, true).sheets[0]!.cells[0]!.value).toEqual({
    kind: excelValue === "#VALUE!" ? "error" : "string", value: excelValue
  });
});

it("keeps native LEFT array errors distinct before export selects the standard XLSX name", async () => {
  const source = utils.book_new();
  const sheet = utils.aoa_to_sheet([[0]]);
  utils.sheet_set_array_formula(sheet, "A1:C1", "_xlfngnumeric.LEFT({1,#DIV/0!,3},NA())");
  utils.book_append_sheet(source, sheet, "Text");
  const book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  const calculated = recalculateWorkbook(book, context, true);
  expect(calculated.sheets[0]!.cells.map(cell => cell.value)).toEqual([
    { kind: "error", value: "#N/A" }, { kind: "error", value: "#N/A" }, { kind: "error", value: "#N/A" }
  ]);
  const output = await createXlsxWriter("2008")(calculated, [], context);
  expect(read(output).Sheets.Text!.A1).toMatchObject({ f: "LEFT({1,#DIV/0!,3},NA())", F: "A1:C1" });
  const reopened = await readXlsx(output, context);
  expect(recalculateWorkbook(reopened, context, true).sheets[0]!.cells.map(cell => cell.value)).toEqual([
    { kind: "error", value: "#N/A" }, { kind: "error", value: "#DIV/0!" }, { kind: "error", value: "#N/A" }
  ]);
});
