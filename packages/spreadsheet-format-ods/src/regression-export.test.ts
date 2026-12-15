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

// Independent least squares: slope 1, intercept 10, SSE 126, residual df 3.
// Exponential control: y = 8 * 2^x. No INDEX calls or retained formula caches.
it.each(["strict", "extended"] as const)("exports XLSX regression calls as standard %s OpenFormula", async profile => {
  const book = await readXlsx(await readFile(new URL("./fixtures/regression/minimal.xlsx", import.meta.url)), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.formula)).toEqual([
    '=SUM(EXCEL.LINEST(B1:B5,A1:A5,TRUE,FALSE))', '=SUM(EXCEL.TREND(B1:B5,A1:A5,3))',
    '=SUM(EXCEL.GROWTH(E1:E5,D1:D5,5))', '=EXCEL.STEYX(B1:B5,A1:A5)',
    '=SUM(logest(E1:E5,D1:D5))', '=slope(B1:B5,A1:A5)', '=intercept(B1:B5,A1:A5)'
  ]);
  const before = structuredClone(book), bytes = await createOdfWriter(profile)(book, [], context);
  const xml = await contentXml(bytes);
  for (const formula of [
    'SUM(LINEST([.B1:.B5];[.A1:.A5];TRUE();FALSE()))', 'SUM(TREND([.B1:.B5];[.A1:.A5];3))',
    'SUM(GROWTH([.E1:.E5];[.D1:.D5];5))', 'STEYX([.B1:.B5];[.A1:.A5])',
    'SUM(LOGEST([.E1:.E5];[.D1:.D5]))', 'SLOPE([.B1:.B5];[.A1:.A5])', 'INTERCEPT([.B1:.B5];[.A1:.A5])'
  ]) expect(xml).toContain(`table:formula="of:=${formula}"`);
  expect(xml).not.toContain("ORG.GNUMERIC.EXCEL.");
  expect(book).toEqual(before);
  const reopened = await readOdf(bytes, context);
  const uncached: Workbook = { ...reopened, sheets: reopened.sheets.map(sheet => ({ ...sheet,
    cells: sheet.cells.map(cell => {
      if (!cell.formula) return cell;
      const { cachedResult: ignored, ...rest } = cell;
      return { ...rest, value: { kind: "blank" as const } };
    })
  })) };
  expect(recalculateWorkbook(uncached, context, true).sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual([11, 13, 256, Math.sqrt(42), 10, 1, 10].map(value => ({ kind: "number", value: expect.closeTo(value, 9) })));
  const native = await contentXml(await createOdfWriter(profile)(reopened, [], context));
  expect(native).not.toContain("ORG.GNUMERIC.");
});

// Output formulas and values independently checked with LibreOffice 24.2.7.2.
// OpenFormula preserves Excel's implicit predictor orientation. Native Gnumeric's
// evaluator uses a column instead, so an internal round trip is not the oracle.
it("preserves default arguments and matrix shapes in external regression formulas", async () => {
  const controls: { formula: string; odf: string; expected: number | string }[] = JSON.parse(
    await readFile(new URL("./fixtures/regression/controls.json", import.meta.url), "utf8"));
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: controls.map(({ formula }, row) =>
    ({ row, column: 0, formula: "=" + formula, value: { kind: "blank" } })) }] };
  const xml = await contentXml(await createOdfWriter("strict")(book, [], context));
  for (const { odf } of controls) expect(xml).toContain(`table:formula="of:=${odf}"`);
  expect(xml).not.toContain("ORG.GNUMERIC.EXCEL.");
});

it("preserves native calls, literals and unrelated names", async () => {
  const formulas = [
    '=LINEST({2;4;6},,TRUE,TRUE)', '=TREND({2,4,6})', '=GROWTH({2;4;8})',
    '=STEYX({1;2;4},{1;2;3})', '=EXCEL.CUSTOM("EXCEL.LINEST")', '=EXCEL.LINEST_CUSTOM("EXCEL.TREND")'
  ];
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: formulas.map((formula, row) =>
    ({ row, column: 0, formula, value: { kind: "blank" } })) }] };
  const xml = await contentXml(await createOdfWriter("strict")(book, [], context));
  for (const formula of [
    'LINEST({2|4|6};;TRUE();TRUE())', 'TREND({2;4;6})', 'GROWTH({2|4|8})', 'STEYX({1|2|4};{1|2|3})',
    'ORG.GNUMERIC.EXCEL.CUSTOM(&quot;EXCEL.LINEST&quot;)',
    'ORG.GNUMERIC.EXCEL.LINEST_CUSTOM(&quot;EXCEL.TREND&quot;)'
  ]) expect(xml).toContain(`table:formula="of:=${formula}"`);
});
