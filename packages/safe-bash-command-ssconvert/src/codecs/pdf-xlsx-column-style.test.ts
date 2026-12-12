import {readFile} from "node:fs/promises";
import {createZipCodec} from "@poe-code/office-package";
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
async function fixture(rows?: string) {
  const bytes = await readFile(new URL("../fixtures/xlsx-column-style/column_style.xlsx", import.meta.url));
  if (rows === undefined) return readXlsx(bytes, context);
  const zip = createZipCodec(), limits = {maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000,
    maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096};
  const archive = await zip.readZipArchive(bytes, limits, context.signal);
  const entries = await Promise.all(archive.entries.map(async entry => {
    if (entry.name !== "xl/worksheets/sheet1.xml") return entry;
    const chunks: Uint8Array[] = [];
    for await (const chunk of zip.decodeZipEntry(entry, limits, context.signal)) chunks.push(chunk);
    return zip.makeZipEntry(entry.name, new TextEncoder().encode(Buffer.concat(chunks).toString().replace("<sheetData/>", `<sheetData>${rows}</sheetData>`)),
      {modified: new Date("2000-01-01Z"), mode: 0o644, directory: false, symlink: false, compression: "store"}, limits, context.signal);
  }));
  const book = await readXlsx(await zip.writeZipArchive({...archive, entries}, limits, context.signal), context);
  return {...book, names: [{name: "Print_Area", sheet: book.sheets[0]!.id, expression: "Sheet1!$A$1:$B$2"}]};
}
it("prints the inherited A1 fill without expanding the 1025-column extent", async () => {
  const rectangles = vi.spyOn(PDFPage.prototype, "drawRectangle");
  try {
    const result = await pdfText(await writePdf(await fixture(), [], context));
    expect(result.pdf.getPageCount()).toBe(1);
    expect(rectangles).toHaveBeenCalledTimes(1);
    expect(rectangles.mock.calls[0]![0]!.color).toMatchObject({red: 1, green: 0.2, blue: 0.2});
    expect(result.runs.map(run => run.text).join(" ")).toContain("Sheet1");
    expect(result.runs.map(run => run.text).join(" ")).toContain("Page 1");
  } finally {rectangles.mockRestore();}
});
it.each([undefined, "1", "0"])("preserves blank allocation equivalence and explicit style %s", async style => {
  const rectangles = vi.spyOn(PDFPage.prototype, "drawRectangle");
  try {
    const cells = `<row r="1"><c r="A1"${style === undefined ? "" : ` s="${style}"`}><v>12</v></c></row><row r="2"><c r="B2"><v>34</v></c></row>`;
    const book = await fixture(cells), before = structuredClone(book);
    const result = await pdfText(await writePdf(book, [], context));
    const paint = [...rectangles.mock.calls];
    expect(paint).toHaveLength(style === "0" ? 3 : 4);
    expect(result.pdf.getPageCount()).toBe(1);
    expect(result.runs.map(run => run.text)).toEqual(expect.arrayContaining(["12", "34"]));
    expect(book).toEqual(before);
    rectangles.mockClear();
    const allocated = await fixture(cells.replace('</c></row>', '</c><c r="B1" s="1"/></row>').replace('<row r="2">', '<row r="2"><c r="A2" s="1"/>'));
    await writePdf(allocated, [], context);
    expect(rectangles.mock.calls).toEqual(paint);
  } finally {rectangles.mockRestore();}
});
it.each(["rows", "columns"] as const)("skips inherited fills on hidden %s", async axis => {
  const book = await fixture('<row r="1"><c r="A1"><v>12</v></c></row><row r="2"><c r="B2"><v>34</v></c></row>');
  const sheet = book.sheets[0]!;
  const rectangles = vi.spyOn(PDFPage.prototype, "drawRectangle");
  try {
    // Preserve the two print-area entries without overlapping an imported repeated range.
    const items = [0, 1].map(index => ({
      ...sheet[axis]?.find(item => item.index <= index && index < item.index + (item.repetitions ?? 1)),
      index, repetitions: 1, ...(index === 1 ? {hidden: true} : {})
    }));
    await writePdf({...book, sheets: [{...sheet, [axis]: items}]}, [], context);
    expect(rectangles).toHaveBeenCalledTimes(2);
  } finally {rectangles.mockRestore();}
});
it("lets an explicit default row style replace the column fill", async () => {
  const rectangles = vi.spyOn(PDFPage.prototype, "drawRectangle");
  try {
    await writePdf(await fixture('<row r="1" s="0" customFormat="1"><c r="A1"><v>12</v></c></row><row r="2"><c r="B2"><v>34</v></c></row>'), [], context);
    expect(rectangles).toHaveBeenCalledTimes(2);
  } finally {rectangles.mockRestore();}
});
