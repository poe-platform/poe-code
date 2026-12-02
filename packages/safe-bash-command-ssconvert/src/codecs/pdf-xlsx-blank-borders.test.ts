import {createZipCodec} from "@poe-code/office-package";
import {readFile} from "node:fs/promises";
import {expect, it, vi} from "vitest";
import {PDFPage} from "pdf-lib";
import {suppliedDefaultFont} from "safe-bash-pdf-engine";
import type {CapabilityContext} from "../contracts.js";
import type {Workbook} from "../workbook.js";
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

// Apache POI (Apache-2.0), test-data/spreadsheet/GeneralFormatTests.xlsx at
// 52401ba0d834014c098a60873f24022ee401df3f; SHA256
// 607ff06ff0295d0920d81b27e09b91e86301b9f3862d1d22b093f8f8c5a4de28.
it("ignores distant blank borders after a long empty run in Calc's implicit print area", async () => {
  const book = await readXlsx(await readFile(new URL("../fixtures/xlsx-blank-borders/GeneralFormatTests.xlsx", import.meta.url)), context);
  const sheet = book.sheets[1]!;
  expect(sheet.name).toBe("Tests");
  const border = sheet.cells.find(cell => cell.row === 354 && cell.column === 2)!;
  expect(border.value.kind).toBe("blank");
  const original = await pdfText(await writePdf(book, [], context, {skipEmptyPages: true}));
  const control = await pdfText(await writePdf({...book, sheets: [book.sheets[0]!, {...sheet,
    cells: sheet.cells.filter(cell => cell !== border)}]}, [], context, {skipEmptyPages: true}));
  expect(original.pdf.getPageCount()).toBe(3);
  expect(original.runs).toEqual(control.runs);
  expect(original.runs.filter(run => run.page === 3).map(run => run.text)).toContain("73");
  expect(original.runs.filter(run => run.page === 3).map(run => run.text)).not.toContain("74");
});

it.each([83, 84])("Calc's implicit extent stops after %s unformatted blank rows", async gap => {
  const book = await readXlsx(await input(), context), sheet = book.sheets[0]!;
  const border = sheet.cells.find(cell => cell.value.kind === "blank" && cell.style)!;
  const moved = {...sheet, cells: [sheet.cells[0]!, {...border, row: gap + 1}]};
  const lines = vi.spyOn(PDFPage.prototype, "drawLine");
  try {
    // Scaling keeps the border on a populated page, independently of empty-page suppression.
    await writePdf({...book, sheets: [moved]}, ["scale=25"], context, {skipEmptyPages: true});
    expect(lines.mock.calls.length > 0).toBe(gap < 84);
    lines.mockClear();
    await writePdf({...book, sheets: [moved], names: [{name: "Print_Area", sheet: sheet.id,
      expression: `$A$1:$A$${gap + 2}`} ]}, ["scale=25"], context, {skipEmptyPages: true});
    expect(lines.mock.calls.length).toBeGreaterThan(0);
  } finally {lines.mockRestore();}
});

it("retains C355's border in an explicit print range", async () => {
  const book = await readXlsx(await readFile(new URL("../fixtures/xlsx-blank-borders/GeneralFormatTests.xlsx", import.meta.url)), context);
  const sheet = book.sheets[1]!;
  const selected = {...book, names: [{name: "Print_Area", sheet: sheet.id, expression: "Tests!$A$1:$D$355"}],
    sheets: book.sheets};
  const lines = vi.spyOn(PDFPage.prototype, "drawLine");
  try {
    const reference = await pdfText(await writePdf(selected, ["scale=25"], context));
    const strokes = [...lines.mock.calls];
    lines.mockClear();
    const result = await pdfText(await writePdf(selected, ["scale=25"], context, {skipEmptyPages: true}));
    expect(reference.pdf.getPageCount()).toBe(3);
    expect(result.pdf.getPageCount()).toBe(3);
    expect(lines.mock.calls).toEqual(strokes);
    const control = {...selected, sheets: [book.sheets[0]!, {...selected.sheets[1]!,
      cells: sheet.cells.map(cell => cell.row === 354 && cell.column === 2 ? ({row: cell.row, column: cell.column, value: cell.value}) : cell)}]};
    expect((await pdfText(await writePdf(control, ["scale=25"], context, {skipEmptyPages: true}))).pdf.getPageCount()).toBe(2);
  } finally {lines.mockRestore();}
});

it.each(["visible", "hidden-row", "hidden-column", "merged", "merged-hidden"])("retains explicit border pages using print visibility (%s)", async mode => {
  const book = await readXlsx(await readFile(fixture), context);
  const border = book.sheets[0]!.cells.find(cell => cell.value.kind === "blank" && cell.style)!;
  const merged = mode.startsWith("merged");
  const selected: Workbook = {names: [{name: "Print_Area", sheet: "one", expression: "Sheet1!$A$1:$B$121"}],
    sheets: [{id: "one", name: "Sheet1", view: {xlsx: true}, cells: [
      {row: 0, column: 0, value: {kind: "string", value: "body"}}, {...border, row: 60, column: 1}],
    ...(merged ? {merges: [{startRow: 60, endRow: 120, startColumn: 1, endColumn: 1}]} : {}),
    ...(mode === "hidden-row" || mode === "merged-hidden" ? {rows: [{index: 60, hidden: true, repetitions: merged ? 61 : 1}]} : {}),
    ...(mode === "hidden-column" ? {columns: [{index: 1, hidden: true}]} : {})}]};
  const lines = vi.spyOn(PDFPage.prototype, "drawLine");
  try {
    const result = await pdfText(await writePdf(selected, [], context, {skipEmptyPages: true}));
    expect(result.pdf.getPageCount()).toBe(mode === "merged" ? 3 : mode === "visible" ? 2 : 1);
    expect(lines.mock.calls.length > 0).toBe(mode === "merged" || mode === "visible");
  } finally {lines.mockRestore();}
});
