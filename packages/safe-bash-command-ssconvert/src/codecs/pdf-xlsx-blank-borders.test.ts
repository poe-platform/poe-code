import {createZipCodec} from "@poe-code/office-package";
import {readFile} from "node:fs/promises";
import {expect, it, vi} from "vitest";
import {PDFPage} from "pdf-lib";
import {suppliedDefaultFont} from "safe-bash-pdf-engine";
import type {CapabilityContext} from "../contracts.js";
import {defaultSsconvertLimits} from "../engine.js";
import {readXlsx} from "./xlsx.js";
import {writePdf} from "./pdf.js";
import {pdfText} from "./pdf-text.test-support.js";

const context: CapabilityContext = {signal: new AbortController().signal, own() {},
  environment: {env: {}, locale: "C", timezone: "UTC"}, limits: defaultSsconvertLimits,
  fonts: {async resolve() {return suppliedDefaultFont().bytes;}}};
const fixture = new URL("../fixtures/xlsx-blank-borders/cond_format_formula_listener.xlsx", import.meta.url);

async function input(withRule = true, printArea?: string) {
  const bytes = await readFile(fixture);
  if (withRule && !printArea) return bytes;
  const zip = createZipCodec(), limits = {maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000,
    maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096};
  const archive = await zip.readZipArchive(bytes, limits, context.signal);
  const entries = await Promise.all(archive.entries.map(async entry => {
    if (entry.name !== "xl/worksheets/sheet1.xml" && !(printArea && entry.name === "xl/workbook.xml")) return entry;
    const chunks: Uint8Array[] = [];
    for await (const chunk of zip.decodeZipEntry(entry, limits, context.signal)) chunks.push(chunk);
    const xml = Buffer.concat(chunks).toString("utf8");
    if (entry.name === "xl/workbook.xml") return zip.makeZipEntry(entry.name, new TextEncoder().encode(xml.replace("</definedNames>",
      `<definedName name="_xlnm.Print_Area" localSheetId="0">${printArea}</definedName></definedNames>`)),
    {modified: new Date("2000-01-01Z"), mode: 0o644, directory: false, symlink: false, compression: "store"}, limits, context.signal);
    if (withRule) return entry;
    const start = xml.indexOf("<conditionalFormatting "), end = xml.indexOf("</conditionalFormatting>") + "</conditionalFormatting>".length;
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    return zip.makeZipEntry(entry.name, new TextEncoder().encode(xml.slice(0, start) + xml.slice(end)),
      {modified: new Date("2000-01-01Z"), mode: 0o644, directory: false, symlink: false, compression: "store"}, limits, context.signal);
  }));
  return zip.writeZipArchive({...archive, entries}, limits, context.signal);
}

it.each([true, false])("prints the empty A10:A11 border perimeter without a sentinel (conditional rule=%s)", async withRule => {
  const book = await readXlsx(await input(withRule), context), sheet = book.sheets[0]!;
  expect(sheet.cells.filter(cell => cell.value.kind !== "blank").map(cell => cell.row)).toEqual([0]);
  const lines = vi.spyOn(PDFPage.prototype, "drawLine");
  try {
    const result = await pdfText(await writePdf(book, [], context));
    const perimeter = [...lines.mock.calls];
    expect(perimeter.length).toBeGreaterThan(0);
    expect(result.pdf.getPageCount()).toBe(1);
    lines.mockClear();
    await writePdf({...book, sheets: [{...sheet, cells: [...sheet.cells,
      {row: 11, column: 0, value: {kind: "string", value: "END"}}]}]}, [], context);
    expect(lines.mock.calls).toEqual(perimeter);
  } finally {lines.mockRestore();}
});

it.each(["rows", "columns"] as const)("excludes bordered blanks on hidden %s from the extent", async axis => {
  const book = await readXlsx(await readFile(fixture), context), sheet = book.sheets[0]!;
  const lines = vi.spyOn(PDFPage.prototype, "drawLine");
  try {
    await writePdf({...book, sheets: [{...sheet, [axis]: axis === "rows"
      ? [{index: 9, hidden: true}, {index: 10, hidden: true}] : [{index: 0, hidden: true}]}]}, [], context);
    expect(lines).not.toHaveBeenCalled();
  } finally {lines.mockRestore();}
});

it("does not expand XLSX bounds for allocation-only cells or whole-column formatting", async () => {
  const book = await readXlsx(await readFile(fixture), context), sheet = book.sheets[0]!;
  const result = await pdfText(await writePdf({...book, sheets: [{...sheet,
    cells: [...sheet.cells.filter(cell => cell.value.kind !== "blank"),
      {row: 1048575, column: 0, value: {kind: "blank"}}],
    columns: [{index: 0, style: sheet.cells[1]!.style!}]}]}, [], context));
  expect(result.pdf.getPageCount()).toBe(1);
});

it("paginates through blank bordered cells beyond the first page", async () => {
  const book = await readXlsx(await input(), context), sheet = book.sheets[0]!;
  const moved = {...sheet, cells: sheet.cells.map(cell => cell.value.kind === "blank" ? {...cell, row: cell.row + 100} : cell)};
  const lines = vi.spyOn(PDFPage.prototype, "drawLine");
  try {
    const {pdf} = await pdfText(await writePdf({...book, sheets: [moved]}, [], context));
    expect(pdf.getPageCount()).toBeGreaterThan(1);
    expect(lines.mock.calls.length).toBeGreaterThan(0);
  } finally {lines.mockRestore();}
});

it.each(["$A$1", "$A$1:$A$11", "$A$1,$A$10:$A$11"])("honors explicit XLSX print area %s", async expression => {
  const book = await readXlsx(await input(false, expression), context);
  const lines = vi.spyOn(PDFPage.prototype, "drawLine");
  try {
    const {pdf} = await pdfText(await writePdf(book, [], context));
    expect(lines.mock.calls.length > 0).toBe(expression !== "$A$1");
    expect(pdf.getPageCount()).toBe(expression.includes(",") ? 2 : 1);
  } finally {lines.mockRestore();}
});
