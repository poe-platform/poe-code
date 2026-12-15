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

function withoutCaches(book: Workbook): Workbook {
  return { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell => {
    if (!cell.formula) return cell;
    const { cachedResult: ignored, ...rest } = cell;
    return { ...rest, value: { kind: "blank" as const } };
  }) })) };
}

// Independent values recorded with LibreOffice 24.2.7.2 after removing formula caches.
it.each(["strict", "extended"] as const)("exports XLSX INDIRECT A1 and R1C1 calls in %s ODS", async profile => {
  const book = await readXlsx(await readFile(new URL("./fixtures/indirect/minimal.xlsx", import.meta.url)), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula?.includes("INDIRECT")).map(cell => cell.formula))
    .toEqual(['=EXCEL.INDIRECT("A1")', '=EXCEL.INDIRECT("R2C1",FALSE)', '=EXCEL.INDIRECT("A1",TRUE)']);
  const before = structuredClone(book), bytes = await createOdfWriter(profile)(book, [], context), xml = await contentXml(bytes);
  for (const formula of ['INDIRECT(&quot;A1&quot;)', 'INDIRECT(&quot;R2C1&quot;;FALSE())',
    'SUM([.A1:.A2])', 'INDIRECT(&quot;A1&quot;;TRUE())']) expect(xml).toContain(`table:formula="of:=${formula}"`);
  expect(xml).not.toContain("ORG.GNUMERIC.EXCEL.INDIRECT");
  expect(book).toEqual(before);
  const reopened = await readOdf(bytes, context);
  expect(recalculateWorkbook(withoutCaches(reopened), context, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual([3, 3, 20, 17, 17, 3].map(value => ({ kind: "number", value })));
});

it("preserves quoted Unicode reference strings and scoped names from XLSX", async () => {
  const book = await readXlsx(await readFile(new URL("./fixtures/indirect/quoted-sheets.xlsx", import.meta.url)), context);
  const bytes = await createOdfWriter("strict")(book, [], context), xml = await contentXml(bytes);
  for (const sheet of ["O''Brien 🧪", "東京 Data", "A1", "x.y"])
    expect(xml).toContain(`table:formula="of:=INDIRECT(&quot;'${sheet}'!B1&quot;)"`);
  expect(xml).not.toContain("ORG.GNUMERIC.EXCEL.INDIRECT");
  const calculated = recalculateWorkbook(withoutCaches(await readOdf(bytes, context)), context, true);
  expect(calculated.sheets.map(sheet => sheet.cells.map(cell => cell.value))).toEqual([
    [3, 6, 6, 5, 2], [-5, -15, -10, -2, 3], [7, 28, 14, 11, 4], [11, 55, 22, 16, 5],
    [3, 6, 5, 16, -5, -15, -2, 38, 7, 28, 11, 11, 55, 16]
  ].map(values => values.map(value => ({ kind: "number", value }))));
});

it("retains distinct omitted styles, dynamic strings, nested references and native ODS calls", async () => {
  const formulas = [
    '=EXCEL.INDIRECT("R2C1",)', '=INDIRECT("A1",)', '=SUM(EXCEL.INDIRECT("A1:A2"))',
    '=EXCEL.INDIRECT("A"&2,TRUE)', '=EXCEL.INDIRECT("EXCEL.INDIRECT!A1")', '=EXCEL.INDIRECT_CUSTOM("A1")'
  ];
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 3 } },
    { row: 1, column: 0, value: { kind: "number", value: 17 } },
    ...formulas.map((formula, row) => ({ row, column: 1, formula, value: { kind: "blank" as const } }))
  ] }] };
  const before = structuredClone(book), bytes = await createOdfWriter("strict")(book, [], context), xml = await contentXml(bytes);
  for (const formula of ['INDIRECT(&quot;R2C1&quot;;FALSE())', 'INDIRECT(&quot;A1&quot;;TRUE())',
    'SUM(INDIRECT(&quot;A1:A2&quot;))', 'INDIRECT(&quot;A&quot;&amp;2;TRUE())',
    'INDIRECT(&quot;EXCEL.INDIRECT!A1&quot;)', 'ORG.GNUMERIC.EXCEL.INDIRECT_CUSTOM(&quot;A1&quot;)'])
    expect(xml).toContain(`table:formula="of:=${formula}"`);
  expect(book).toEqual(before);
  const reopened = await readOdf(bytes, context);
  const calculated = recalculateWorkbook(withoutCaches(reopened), context, true);
  expect(calculated.sheets[0]!.cells.filter(cell => cell.column === 1).slice(0, 4).map(cell => cell.value))
    .toEqual([17, 3, 20, 17].map(value => ({ kind: "number", value })));
  const native = await contentXml(await createOdfWriter("strict")(reopened, [], context));
  expect(native).toContain('table:formula="of:=INDIRECT(&quot;A1&quot;;TRUE())"');
  expect(native).toContain('table:formula="of:=INDIRECT(&quot;R2C1&quot;;FALSE())"');
});
