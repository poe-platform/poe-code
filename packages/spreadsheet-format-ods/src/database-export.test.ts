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
const names = ["DMIN", "DMAX", "DAVERAGE"];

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

// Independent controls: 3,6,9 -> min 3, max 9, mean 6, sum 18, count 3.
it.each(["strict", "extended"] as const)("exports XLSX database functions as portable %s OpenFormula", async profile => {
  const book = await readXlsx(await readFile(new URL("./fixtures/database/minimal.xlsx", import.meta.url)), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.formula)).toEqual(
    [...names.map(name => "EXCEL." + name), "DSUM", "DCOUNT"].map(name => `=${name}(A1:B4,"Amount",D1:D2)`));
  const before = structuredClone(book), bytes = await createOdfWriter(profile)(book, [], context), xml = await contentXml(bytes);
  expect(xml).not.toContain("ORG.GNUMERIC.EXCEL.");
  for (const name of [...names, "DSUM", "DCOUNT"])
    expect(xml).toContain(`${name}([.A1:.B4];&quot;Amount&quot;;[.D1:.D2])`);
  for (const name of ["DSUM", "DCOUNT"])
    expect(xml).toContain(`table:formula="of:=${name}([.A1:.B4];&quot;Amount&quot;;[.D1:.D2])"`);
  expect(book).toEqual(before);
  const reopened = recalculateWorkbook(withoutCaches(await readOdf(bytes, context)), context, true);
  expect(reopened.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual([3, 9, 6, 18, 3].map(value => ({ kind: "number", value })));
});

// Cache-free exports verified in LibreOffice 24.2.7.2 and Gnumeric 1.12.56:
// absent/blank/text -> 0,0,#DIV/0!;
// numeric 3,9 -> 3,9,6; selected typed #N/A propagates. Native Gnumeric
// calls instead return #NUM! for the first three groups.
it("preserves Excel empty and typed-error results while leaving native Gnumeric calls distinct", async () => {
  const book = await readXlsx(await readFile(new URL("./fixtures/database/boundaries.xlsx", import.meta.url)), context);
  const number = (value: number) => ({ kind: "number", value });
  const error = (value: string) => ({ kind: "error", value });
  const empty = [number(0), number(0), error("#DIV/0!")];
  const expected = [...empty, ...empty, ...empty, ...[3, 9, 6].map(number), ...names.map(() => error("#N/A"))];
  const bytes = await createOdfWriter("strict")(book, [], context);
  const reopened = withoutCaches(await readOdf(bytes, context));
  expect(recalculateWorkbook(reopened, context, true).sheets[0]!.cells.filter(cell => cell.column >= 5).map(cell => cell.value)).toEqual(expected);
  // Live criteria must still select new rows after export, without formula caches.
  const changed: Workbook = { ...reopened, sheets: reopened.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
    cell.row === 1 && cell.column === 3 ? { ...cell, value: { kind: "string" as const, value: "num" } } : cell) })) };
  expect(recalculateWorkbook(changed, context, true).sheets[0]!.cells.filter(cell => cell.column >= 5).slice(0, 3).map(cell => cell.value))
    .toEqual([3, 9, 6].map(number));
  const native: Workbook = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
    cell.formula ? { ...cell, formula: cell.formula.replace("EXCEL.", "") } : cell) })) };
  const nativeBytes = await createOdfWriter("strict")(native, [], context), xml = await contentXml(nativeBytes);
  expect(xml).not.toContain("IF(");
  expect(recalculateWorkbook(withoutCaches(await readOdf(nativeBytes, context)), context, true).sheets[0]!.cells.filter(cell => cell.column >= 5).map(cell => cell.value))
    .toEqual([...Array.from({ length: 9 }, () => error("#NUM!")), ...expected.slice(9)]);
});

it("preserves literal criteria, nested calls and unrelated names", async () => {
  const formulas = ['=SUM(EXCEL.DMIN(A1:B4,"EXCEL.DMAX",D1:D2))', '=EXCEL.DMIN_CUSTOM("EXCEL.DAVERAGE")'];
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: formulas.map((formula, row) =>
    ({ row, column: 0, formula, value: { kind: "blank" } })) }] };
  const xml = await contentXml(await createOdfWriter("strict")(book, [], context));
  expect(xml).toContain('table:formula="of:=SUM(IF(');
  expect(xml).toContain('DMIN([.A1:.B4];&quot;EXCEL.DMAX&quot;;[.D1:.D2])');
  expect(xml).toContain('ORG.GNUMERIC.EXCEL.DMIN_CUSTOM(&quot;EXCEL.DAVERAGE&quot;)');
});

it.each(["#NUM!", "#DIV/0!", "#VALUE!"])("does not turn selected %s errors into empty results", async value => {
  const book = await readXlsx(await readFile(new URL("./fixtures/database/boundaries.xlsx", import.meta.url)), context);
  const changed: Workbook = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
    cell.row === 5 && cell.column === 1 ? { ...cell, value: { kind: "error" as const, value } } : cell) })) };
  const bytes = await createOdfWriter("strict")(changed, [], context);
  const calculated = recalculateWorkbook(withoutCaches(await readOdf(bytes, context)), context, true);
  expect(calculated.sheets[0]!.cells.filter(cell => cell.row === 4 && cell.column >= 5).map(cell => cell.value))
    .toEqual(names.map(() => ({ kind: "error", value })));
});
