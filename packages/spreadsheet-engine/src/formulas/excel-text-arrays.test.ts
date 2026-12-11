import { readFile } from "node:fs/promises";
import { read, utils } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each([
  ["broadcast", ["Adio", 4, 2, "Pe * ", 4, "os", "Ad"]],
  ["padding", ["H", "la", "#N/A", 4, "ol"]]
] as const)("recalculates uncached Excel text array %s formulas and preserves their metadata", async (name, expected) => {
  const input = await readFile(new URL(`./fixtures/excel-text-array-${name}.xlsx`, import.meta.url));
  let book = await readXlsx(input, context);
  const original = read(input, { sheetStubs: true }).Sheets[book.sheets[0]!.name]!;
  for (let pass = 0; pass < 2; pass++) {
    const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(output).Sheets[book.sheets[0]!.name]!;
    for (const [index, value] of expected.entries()) {
      const address = `C${index + 1}`;
      expect(saved[address]).toMatchObject({
        t: value === "#N/A" ? "e" : typeof value === "number" ? "n" : "s",
        v: value === "#N/A" ? 42 : value,
        f: original[address]!.f, F: original[address]!.F
      });
    }
    book = await readXlsx(output, context);
  }
});

// Independent Excel caches from IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/TEXT/MID_LEFT_RIGHT_arrays.xlsx (see fixture notice).
it("matches independent Excel array caches after forced recalculation and XLSX export", async () => {
  const input = await readFile(new URL("./fixtures/excel-text-arrays-independent.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const original = read(input);
  const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const saved = read(output);
  const reopened = await readXlsx(output, context);
  for (const [index, sheet] of book.sheets.entries()) {
    expect(reopened.sheets[index]!.formulaGroups?.map(group => [group.expression, group.range]))
      .toEqual(sheet.formulaGroups?.map(group => [group.expression, group.range]));
  }
  for (const [sheet, ranges] of [["Sheet1", ["B27:C30", "E17:E20"]], ["Sheet2", ["G1:I7", "E17:F23"]]] as const) {
    for (const range of ranges) {
      const { s, e } = utils.decode_range(range);
      for (let r = s.r; r <= e.r; r++) for (let c = s.c; c <= e.c; c++) {
        const address = utils.encode_cell({ r, c });
        const before = original.Sheets[sheet]![address]!;
        expect(saved.Sheets[sheet]![address], `${sheet}!${address}`).toMatchObject({
          t: before.t, v: before.v, ...(before.f ? { f: expect.any(String) } : {}), ...(before.F ? { F: before.F } : {})
        });
      }
    }
  }
});

it.each([
  ['=EXCEL.MID("Hola",{1,2,3,4},{1,2,3})', [["H", "ol", "la", "#N/A"]]],
  ['=EXCEL.LEFT({"abcd","efgh";"ijkl","mnop"},{1,2,3})', [["a", "ef", "#N/A"], ["i", "mn", "#N/A"]]],
  ['=EXCEL.LEFT({"abcd","efgh"},{2})', [["ab", "ef"]]],
  ['=EXCEL.LEFT({"abcd","efgh"},{1,-1})', [["a", "#VALUE!"]]],
  ['=EXCEL.LEFT({"abcd","efgh"},{1,2})', [["a", "ef"]]]
] as const)("expands and pads each Excel axis independently: %s", (expression, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [], formulaGroups: [
    { id: "a", kind: "array", expression, arrayStringLiterals: true,
      range: { startRow: 0, endRow: expected.length - 1, startColumn: 0, endColumn: expected[0].length - 1 } }
  ] }] }, context, true);
  for (const cell of book.sheets[0]!.cells) {
    const value = expected[cell.row]![cell.column]!;
    expect(cell.value).toEqual({ kind: value.startsWith("#") ? "error" : "string", value });
  }
  expect(book.sheets[0]!.cells).toHaveLength(expected.length * expected[0].length);
});

it("preserves native Gnumeric rejection of differently shaped scalar arguments", () => {
  const expression = '=LEFT({"hola","Adios"},{1;2;3;4})';
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [], formulaGroups: [
    { id: "a", kind: "array", expression, arrayStringLiterals: true,
      range: { startRow: 0, endRow: 3, startColumn: 0, endColumn: 1 } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#VALUE!" });
});
