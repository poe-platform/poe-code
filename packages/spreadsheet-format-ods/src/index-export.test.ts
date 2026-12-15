import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createZipCodec } from "@poe-code/office-package";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { readXlsx } from "@poe-code/xlsx-ast";
import { createOdfWriter, readOdf } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const limits = { maxArchiveBytes: 100000, maxEntryBytes: 100000, maxTotalBytes: 100000,
  maxMembers: 10, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 100000, chunkSize: 4096 };

async function contentXml(bytes: Uint8Array) {
  const zip = createZipCodec(), archive = await zip.readZipArchive(bytes, limits, context.signal);
  let xml = "";
  for await (const chunk of zip.decodeZipEntry(archive.entries.find(entry => entry.name === "content.xml")!, limits, context.signal))
    xml += new TextDecoder().decode(chunk);
  return xml;
}

// LibreOffice 24.2.7.2 agrees on these values for cache-free XLSX, name-repaired
// ODS and native-authored ODS. Gnumeric 1.12.56 rejects the zero-axis forms;
// its array results are deliberately not used as the OpenFormula oracle.
it.each(["strict", "extended"] as const)("exports XLSX INDEX arrays and references in %s ODS", async profile => {
  const book = await readXlsx(await readFile(new URL("./fixtures/index/minimal.xlsx", import.meta.url)), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.formula)).toEqual([
    '=EXCEL.INDEX(A1:C2,2,3)', '=EXCEL.INDEX(A1:C2,1,2)', '=SUM(EXCEL.INDEX(A1:C2,0,2))',
    '=SUM(EXCEL.INDEX(A1:C2,2,0))', '=ISREF(EXCEL.INDEX(A1:C2,2,3))', '=SUM(A1:C2)'
  ]);
  const before = structuredClone(book), bytes = await createOdfWriter(profile)(book, [], context);
  const xml = await contentXml(bytes);
  for (const formula of [
    'INDEX([.A1:.C2];2;3)', 'INDEX([.A1:.C2];1;2)', 'SUM(INDEX([.A1:.C2];0;2))',
    'SUM(INDEX([.A1:.C2];2;0))', 'ISREF(INDEX([.A1:.C2];2;3))', 'SUM([.A1:.C2])'
  ]) expect(xml).toContain(`table:formula="of:=${formula}"`);
  expect(xml).not.toContain("ORG.GNUMERIC.EXCEL.INDEX");
  expect(book).toEqual(before);
  const reopened = await readOdf(bytes, context);
  const uncached: Workbook = { ...reopened, sheets: reopened.sheets.map(sheet => ({ ...sheet,
    cells: sheet.cells.map(cell => {
      if (!cell.formula) return cell;
      const { cachedResult: ignored, ...rest } = cell;
      return { ...rest, value: { kind: "blank" as const } };
    })
  })) };
  const calculated = recalculateWorkbook(uncached, context, true);
  expect(calculated.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual([23, 12, 34, 66, true, 102].map(value => ({ kind: typeof value, value })));
  expect(calculated.sheets[0]!.cells.filter(cell => !cell.formula).map(cell => cell.value))
    .toEqual([11, 12, 13, 21, 22, 23].map(value => ({ kind: "number", value })));
});

it("preserves INDEX optional arguments, bounds and reference-consuming expressions", async () => {
  const controls = [
    ['SUM(EXCEL.INDEX(A1:C2,,2))', 'SUM(INDEX([.A1:.C2];;2))'],
    ['SUM(EXCEL.INDEX(A1:C2,2,))', 'SUM(INDEX([.A1:.C2];2;))'],
    ['SUM(EXCEL.INDEX(A1:C2,0,0))', 'SUM(INDEX([.A1:.C2];0;0))'],
    ['EXCEL.INDEX(A1:C1,2)', 'INDEX([.A1:.C1];2)'],
    ['EXCEL.INDEX(A1:A2,2)', 'INDEX([.A1:.A2];2)'],
    ['EXCEL.INDEX(A1:C2,2,3,1)', 'INDEX([.A1:.C2];2;3;1)'],
    ['ROW(EXCEL.INDEX(A1:C2,2,3))', 'ROW(INDEX([.A1:.C2];2;3))'],
    ['COLUMN(EXCEL.INDEX(A1:C2,2,3))', 'COLUMN(INDEX([.A1:.C2];2;3))'],
    ['SUM(EXCEL.INDEX({11,12,13;21,22,23},0,2))', 'SUM(INDEX({11;12;13|21;22;23};0;2))'],
    ['ISREF(EXCEL.INDEX({11,12,13;21,22,23},2,3))', 'ISREF(INDEX({11;12;13|21;22;23};2;3))'],
    ['EXCEL.INDEX(A1:C2,3,1)', 'INDEX([.A1:.C2];3;1)'],
    ['EXCEL.INDEX(A1:C2,1,4)', 'INDEX([.A1:.C2];1;4)'],
    ['EXCEL.INDEX(A1:C2,-1,1)', 'INDEX([.A1:.C2];-1;1)'],
    ['EXCEL.INDEX(A1:C2,1,1,2)', 'INDEX([.A1:.C2];1;1;2)'],
    ['EXCEL.INDEX(A1:C2,"invalid",1)', 'INDEX([.A1:.C2];&quot;invalid&quot;;1)'],
    ['INDEX(A1:C2,2,3)', 'INDEX([.A1:.C2];2;3)'],
    ['EXCEL.CUSTOM("EXCEL.INDEX")', 'ORG.GNUMERIC.EXCEL.CUSTOM(&quot;EXCEL.INDEX&quot;)'],
    ['EXCEL.INDEX_CUSTOM(1)', 'ORG.GNUMERIC.EXCEL.INDEX_CUSTOM(1)']
  ];
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: [
    ...[[11, 12, 13], [21, 22, 23]].flatMap((values, row) => values.map((value, column) =>
      ({ row, column, value: { kind: "number" as const, value } }))),
    ...controls.map(([formula], row) =>
      ({ row, column: 5, formula: "=" + formula, value: { kind: "blank" as const } }))
  ] }] };
  const bytes = await createOdfWriter("strict")(book, [], context), xml = await contentXml(bytes);
  for (const [, formula] of controls) expect(xml).toContain(`table:formula="of:=${formula}"`);
  const calculated = recalculateWorkbook(await readOdf(bytes, context), context, true);
  expect(calculated.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value)).toEqual([
    34, 66, 102, 12, 21, 23, 2, 3, 34, false,
    "#REF!", "#REF!", "#REF!", "#REF!", "#VALUE!", 23, "#NAME?", "#NAME?"
  ].map(value => ({ kind: typeof value === "string" ? "error" : typeof value, value })));
});
