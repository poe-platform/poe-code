import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { readXlsx } from "@poe-code/xlsx-ast";
import { createOdfWriter, readOdf } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };

function recalculate(book: Workbook) {
  return recalculateWorkbook({ ...book, sheets: book.sheets.map(sheet => ({ ...sheet,
    cells: sheet.cells.map(cell => {
      if (!cell.formula) return cell;
      const { cachedResult: ignored, ...rest } = cell;
      return { ...rest, value: { kind: "blank" as const } };
    }) })) }, context, true);
}

const values = (book: Workbook, column = 9) => book.sheets[0]!.cells.filter(cell => cell.formula && cell.column === column).map(cell => cell.value);
const expectedValues = (values: readonly (number | string)[]) => values.map(value =>
  ({ kind: typeof value === "number" ? "number" : "error", value }));

// Cache-free exports independently recalculated with LibreOffice 24.2.7.2
// and Gnumeric 1.12.56: numeric [3,4,3,4,12,3], profile [0,#NUM!,4,3,12].
// Typed coercion differs between those readers even for the source XLSX; the
// typed matrix below protects the same-engine Excel profile through ODS.
it.each(["strict", "extended"] as const)("exports numeric XLSX aggregates using standard %s OpenFormula", async profile => {
  const source = await readFile(new URL("./fixtures/aggregation/numeric.xlsx", import.meta.url));
  const original = Buffer.from(source), book = await readXlsx(source, context), before = structuredClone(book);
  const bytes = await createOdfWriter(profile)(book, [], context);
  const xml = new TextDecoder().decode(readZipArchiveEntries(bytes).get("content.xml"));
  expect(xml).not.toContain("ORG.GNUMERIC.EXCEL.");
  expect(xml).toContain("COUNT([.A1:.A3])");
  expect(xml).toContain("SUM([.A1:.A3])/COUNT([.A1:.A3])");
  expect(values(recalculate(await readOdf(bytes, context)))).toEqual(expectedValues([3, 4, 3, 4, 12, 3]));
  expect(source).toEqual(original);
  expect(book).toEqual(before);
});

it.each([
  ["profile", [0, "#NUM!", 4, 3, 12]],
  ["typed", [3, 4, 3, 4, 3, 4, 3, 4, 0, "#DIV/0!", 0, "#N/A", 0, "#DIV/0!", 3, 4, 12, 7]]
] as const)("preserves Excel %s results through repeated cache-free ODS roundtrips", async (fixture, expected) => {
  let book = await readXlsx(await readFile(new URL(`./fixtures/aggregation/${fixture}.xlsx`, import.meta.url)), context);
  expect(values(recalculate(book), fixture === "profile" ? 0 : 9)).toEqual(expectedValues(expected));
  for (let round = 0; round < 2; round++) {
    const bytes = await createOdfWriter("strict")(book, [], context);
    expect(new TextDecoder().decode(readZipArchiveEntries(bytes).get("content.xml"))).not.toContain("ORG.GNUMERIC.EXCEL.");
    book = recalculate(await readOdf(bytes, context));
    expect(values(book, fixture === "profile" ? 0 : 9)).toEqual(expectedValues(expected));
  }
});

it("retains arrays, live references, native profiles and unrelated extension names", async () => {
  const cases = [
    ['EXCEL.COUNT("bad",2,"3",TRUE(),NA())', 3],
    ['EXCEL.COUNT({2,"bad",TRUE,#N/A})', 1],
    ['EXCEL.AVERAGE({2,"bad",TRUE},4)', 3],
    ['EXCEL.AVERAGE("bad",2)', "#VALUE!"],
    ['EXCEL.AVERAGE(NA(),2)', "#N/A"],
    ['EXCEL.AVERAGE()', "#DIV/0!"], ['EXCEL.COUNT()', 0],
    ['EXCEL.COUNT($A$1:A$3)', 2], ['EXCEL.AVERAGE($A$1:A$3)', 4],
    ['COUNT("bad")', "#VALUE!"], ['AVERAGE(1E308,1E308)', 1e308],
    ['EXCEL.COUNT_CUSTOM("EXCEL.AVERAGE")', "#NAME?"],
    ['EXCEL.AVERAGE_CUSTOM("EXCEL.COUNT")', "#NAME?"]
  ] as const;
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 2 } },
    { row: 1, column: 0, value: { kind: "number", value: 6 } },
    ...cases.map(([formula], row) => ({ row, column: 9, formula: "=" + formula, value: { kind: "blank" as const } }))
  ] }] };
  const expected = expectedValues(cases.map(([, value]) => value));
  expect(values(recalculate(book))).toEqual(expected);
  const bytes = await createOdfWriter("strict")(book, [], context);
  const xml = new TextDecoder().decode(readZipArchiveEntries(bytes).get("content.xml"));
  expect(xml).toContain('ORG.GNUMERIC.EXCEL.COUNT_CUSTOM(&quot;EXCEL.AVERAGE&quot;)');
  expect(xml).toContain('ORG.GNUMERIC.EXCEL.AVERAGE_CUSTOM(&quot;EXCEL.COUNT&quot;)');
  expect(xml).toContain('[.$A$1:.A$3]');
  const reopened = await readOdf(bytes, context);
  expect(values(recalculate(reopened))).toEqual(expected);
  const changed: Workbook = { ...reopened, sheets: reopened.sheets.map(sheet => ({ ...sheet,
    cells: [...sheet.cells, { row: 2, column: 0, value: { kind: "number" as const, value: 10 } }] })) };
  expect(values(recalculate(changed)).slice(7, 9)).toEqual(expectedValues([3, 6]));
});
