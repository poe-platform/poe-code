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

// Explicit B2:F2 values determine this oracle. Native CELL differs for Boolean
// contents in LibreOffice 24.2.7.2 and blank contents in Gnumeric 1.12.56.
it.each(["strict", "extended"] as const)("exports XLSX CELL queries with typed contents in %s ODS", async profile => {
  const book = await readXlsx(await readFile(new URL("./fixtures/cell/minimal.xlsx", import.meta.url)), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula?.startsWith("=EXCEL.CELL"))).toHaveLength(13);
  const before = structuredClone(book), bytes = await createOdfWriter(profile)(book, [], context), xml = await contentXml(bytes);
  expect(xml).not.toContain("ORG.GNUMERIC.EXCEL.CELL");
  for (const [query, reference] of [["address", "B2"], ["row", "B2"], ["col", "B2"],
    ...["B2", "C2", "D2", "F2", "E2"].map(reference => ["type", reference])])
    expect(xml).toContain(`table:formula="of:=CELL(&quot;${query}&quot;;[.${reference}])"`);
  for (const reference of ["B2", "C2", "D2", "F2", "E2"])
    expect(xml).toContain(`IF(ISBLANK([.${reference}]);0;CELL(&quot;contents&quot;;[.${reference}]))`);
  expect(xml).toContain('table:formula="of:=SUM([.B2])"');
  expect(book).toEqual(before);
  const reopened = withoutCaches(await readOdf(bytes, context));
  const results = (workbook: Workbook) => recalculateWorkbook(workbook, context, true).sheets[0]!.cells
    .filter(cell => cell.column === 7).map(cell => cell.value);
  expect(results(reopened)).toEqual([
    { kind: "string", value: "$B$2" }, { kind: "number", value: 2 }, { kind: "number", value: 2 },
    { kind: "number", value: 7 }, ...["v", "l", "v", "b", "Zażółć 🧪 東京"].map(value => ({ kind: "string", value })),
    { kind: "boolean", value: true }, { kind: "number", value: 0 }, { kind: "error", value: "#N/A" },
    { kind: "string", value: "v" }, { kind: "number", value: 7 }
  ]);
  // The guard must follow the reference's live type rather than its export cache.
  const changed: Workbook = { ...reopened, sheets: reopened.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
    cell.row === 1 && cell.column === 3 ? { ...cell, value: { kind: "boolean" as const, value: false } } : cell) })) };
  expect(results(changed)[9]).toEqual({ kind: "boolean", value: false });
});

it("retains native CELL and unsupported Excel forms while preserving literal queries and reference syntax", async () => {
  const controls = [
    ['EXCEL.CELL("CoNtEnTs",$A$1:$B$2)', 'IF(ISBLANK(INDEX([.$A$1:.$B$2];1;1));0;CELL(&quot;CoNtEnTs&quot;;[.$A$1:.$B$2]))'],
    ['SUM(EXCEL.CELL("row",$B2))', 'SUM(CELL(&quot;row&quot;;[.$B2]))'],
    [String.raw`EXCEL.CELL("contents",'O\'Brien 🧪'!A$1)`, 'IF(ISBLANK([$\'O\'\'Brien 🧪\'.A$1]);0;CELL(&quot;contents&quot;;[$\'O\'\'Brien 🧪\'.A$1]))'],
    ['CELL("contents",A1)', 'CELL(&quot;contents&quot;;[.A1])'],
    ...["filename", "width", "format", "prefix", "EXCEL.CELL"].map(query =>
      [`EXCEL.CELL("${query}",A1)`, `ORG.GNUMERIC.EXCEL.CELL(&quot;${query}&quot;;[.A1])`]),
    ['EXCEL.CELL("row")', 'ORG.GNUMERIC.EXCEL.CELL(&quot;row&quot;)'],
    ['EXCEL.CELL("row",)', 'ORG.GNUMERIC.EXCEL.CELL(&quot;row&quot;;)'],
    ['EXCEL.CELL(A1,B1)', 'ORG.GNUMERIC.EXCEL.CELL([.A1];[.B1])'],
    ['EXCEL.CELL("contents",INDIRECT("A1"))', 'ORG.GNUMERIC.EXCEL.CELL(&quot;contents&quot;;INDIRECT(&quot;A1&quot;))'],
    ['EXCEL.CELL_CUSTOM("EXCEL.CELL")', 'ORG.GNUMERIC.EXCEL.CELL_CUSTOM(&quot;EXCEL.CELL&quot;)']
  ];
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: controls.map(([formula], row) =>
    ({ row, column: 2, formula: "=" + formula, value: { kind: "blank" } })) },
  { id: "quoted", name: "O'Brien 🧪", cells: [] }] };
  const xml = await contentXml(await createOdfWriter("strict")(book, [], context));
  for (const [, formula] of controls) expect(xml).toContain(`table:formula="of:=${formula}"`);
  const portable: Workbook = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet,
    cells: sheet.cells.filter(cell => cell.row < 4) })) };
  const reopened = withoutCaches(await readOdf(await createOdfWriter("strict")(portable, [], context), context));
  expect(recalculateWorkbook(reopened, context, true).sheets[0]!.cells.map(cell => cell.value)).toEqual([
    { kind: "number", value: 0 }, { kind: "number", value: 2 }, { kind: "number", value: 0 }, { kind: "blank" }
  ]);
});
