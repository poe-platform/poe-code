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

function withoutCaches(book: Workbook): Workbook {
  return { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell => {
    if (!cell.formula) return cell;
    const { cachedResult: ignored, ...rest } = cell;
    return { ...rest, value: { kind: "blank" as const } };
  }) })) };
}

// Cache-free XLSX, repaired ODS and native-authored ODS agree in Gnumeric
// 1.12.56 and LibreOffice 24.2.7.2. LibreOffice's XLSX export stores the three
// Boolean results as numeric 1/0/0; Gnumeric and ODS retain Boolean types.
it.each(["strict", "extended"] as const)("exports scalar XLSX conditionals as interoperable %s OpenFormula", async profile => {
  const source = await readFile(new URL("./fixtures/conditionals/scalar.xlsx", import.meta.url));
  const original = Buffer.from(source), book = await readXlsx(source, context), before = structuredClone(book);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula?.startsWith("=EXCEL.IF"))).toHaveLength(16);
  const bytes = await createOdfWriter(profile)(book, [], context);
  const xml = new TextDecoder().decode(readZipArchiveEntries(bytes).get("content.xml"));
  for (const formula of [
    'IF([.A1]&gt;0;11;1/0)', 'IF([.A2];1/0;12)', 'IF([.A3];13;1/0)',
    'IF([.A1]=0;NA();&quot;東京&quot;)', 'IF([.A5];[.A1];[.A3])', 'IF(FALSE();NA();TRUE())',
    'IF(TRUE();&quot;00123&quot;;NA())', 'IF(FALSE();99)', 'IF(TRUE();;99)',
    'IFERROR(1/0;&quot;fallback&quot;)', 'IFERROR(NA();17)', 'IFERROR([.A1];1/0)',
    'IFERROR([.A6];19)', 'IFERROR(&quot;00123&quot;;1/0)', 'IFERROR(FALSE();NA())',
    'SUM([.A1:.A3])', 'IFERROR([.A4];1/0)'
  ]) expect(xml).toContain(`table:formula="of:=${formula}"`);
  expect(xml).not.toContain("ORG.GNUMERIC.EXCEL.IF");
  expect(book).toEqual(before);
  expect(source).toEqual(original);
  const reopened = await readOdf(bytes, context);
  const calculated = recalculateWorkbook(withoutCaches(reopened), context, true);
  expect(calculated.sheets[0]!.cells.filter(cell => cell.column === 9).map(cell => cell.value))
    .toEqual([11, 12, 13, "東京", 5, true, "00123", false, 0, "fallback", 17, 5, 19, "00123", false, 3, "flag"]
      .map(value => ({ kind: typeof value, value })));
  expect(calculated.sheets[0]!.cells.filter(cell => cell.column === 0).map(cell => cell.value))
    .toEqual(book.sheets[0]!.cells.filter(cell => cell.column === 0).map(cell => cell.value));
});

it("rewrites individual scalar calls while preserving native, array and extension identities", async () => {
  const controls = [
    ['EXCEL.IFERROR(EXCEL.IF(($A$1>0),-A$1,1/0),"EXCEL.IF")', 'IFERROR(IF(([.$A$1]&gt;0);-[.A$1];1/0);&quot;EXCEL.IF&quot;)'],
    ['EXCEL.IFERROR({1;0;2}/{0;0;0},{7,8})', 'ORG.GNUMERIC.EXCEL.IFERROR({1|0|2}/{0|0|0};{7;8})'],
    ['IF(TRUE,1,2)', 'IF(TRUE();1;2)'],
    ['IFERROR(NA(),3)', 'IFERROR(NA();3)'],
    ['EXCEL.IF_CUSTOM("EXCEL.IFERROR")', 'ORG.GNUMERIC.EXCEL.IF_CUSTOM(&quot;EXCEL.IFERROR&quot;)'],
    ['ODF.CUSTOM("EXCEL.IF")', 'CUSTOM(&quot;EXCEL.IF&quot;)'],
    ['EXCEL.IF(TRUE,A1:A2,0)', 'ORG.GNUMERIC.EXCEL.IF(TRUE();[.A1:.A2];0)'],
    ['EXCEL.IFERROR(SEQUENCE(2),0)', 'ORG.GNUMERIC.EXCEL.IFERROR(ORG.GNUMERIC.SEQUENCE(2);0)'],
    ['EXCEL.IF(TRUE,UnknownName,0)', 'ORG.GNUMERIC.EXCEL.IF(TRUE();UnknownName;0)'],
    ['SUM(EXCEL.IF(TRUE,1,2),EXCEL.IF({TRUE;FALSE},{1,2},{7,8}))',
      'SUM(IF(TRUE();1;2);ORG.GNUMERIC.EXCEL.IF({TRUE()|FALSE()};{1;2};{7;8}))']
  ];
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: controls.map(([formula], row) =>
    ({ row, column: 1, formula: "=" + formula, value: { kind: "blank" } })) }] };
  const before = structuredClone(book), bytes = await createOdfWriter("strict")(book, [], context);
  const xml = new TextDecoder().decode(readZipArchiveEntries(bytes).get("content.xml"));
  for (const [, formula] of controls) expect(xml).toContain(`table:formula="of:=${formula}"`);
  expect(book).toEqual(before);
});

it.each([
  ['EXCEL.IF({TRUE;FALSE;TRUE},{1,2},{7,8})', [1, 2, 7, 8, 1, 2]]
] as const)("retains Excel broadcasting through ODS for %s", async (formula, expected) => {
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: [], formulaGroups: [{
    id: "a", kind: "array", expression: formula,
    range: { startRow: 0, endRow: 2, startColumn: 0, endColumn: 1 }
  }] }] };
  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createOdfWriter("strict")(calculated, [], context);
  const reopened = recalculateWorkbook(withoutCaches(await readOdf(bytes, context)), context, true);
  expect(reopened.sheets[0]!.cells.map(cell => cell.value))
    .toEqual(expected.map(value => ({ kind: "number", value })));
});
