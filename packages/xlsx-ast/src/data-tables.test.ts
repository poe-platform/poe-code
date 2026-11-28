import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createZipCodec, type ZipLimits } from "@poe-code/office-package";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 100000, workbookWork: 10000000 } };
const limits: ZipLimits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000,
  maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };

async function fixture(rows: string): Promise<Uint8Array> {
  const zip = createZipCodec();
  const archive = await zip.readZipArchive(await readFile(new URL("./fixtures/what-if-forecast.xlsx", import.meta.url)), limits, context.signal);
  const entry = await zip.makeZipEntry("xl/worksheets/sheet1.xml", new TextEncoder().encode(
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`),
  { modified: new Date("2000-01-01Z"), mode: 0o644, directory: false, symlink: false, compression: "store" }, limits, context.signal);
  return zip.writeZipArchive({ ...archive, entries: archive.entries.map(part => part.name === entry.name ? entry : part) }, limits, context.signal);
}
async function descriptor(bytes: Uint8Array) {
  const zip = createZipCodec(), archive = await zip.readZipArchive(bytes, limits, context.signal);
  const entry = archive.entries.find(p => p.name === "xl/worksheets/sheet1.xml")!;
  const chunks = []; for await (const chunk of zip.decodeZipEntry(entry, limits, context.signal)) chunks.push(chunk);
  const find = (node: XmlElement): XmlElement | undefined => node.localName === "f" && node.attributes.some(a => a.localName === "t" && a.value === "dataTable") ? node : node.children.map(find).find(Boolean);
  const table = find(parseXml(Buffer.concat(chunks).toString()));
  expect(table).toBeDefined();
  expect(table!.text).toBe("");
  return Object.fromEntries(table!.attributes.map(a => [a.localName, a.value]));
}

it.each(["2006", "2008"] as const)("preserves horizontal and two-input table descriptors in %s", async edition => {
  for (const both of [false, true]) {
    const book = await readXlsx(await fixture(`
      <row r="1"><c r="A1"><v>3</v></c><c r="B1"><v>4</v></c></row>
      <row r="3"><c r="B3"><f>A1*B1</f><v>12</v></c><c r="C3"><v>1</v></c><c r="D3"><v>2</v></c></row>
      <row r="4"><c r="B4">${both ? "<v>10</v>" : "<f>A1*10</f><v>30</v>"}</c><c r="C4"><f t="dataTable" ref="C4:D${both ? 5 : 4}" ${both ? 'dt2D="true" r1="A1" r2="B1"' : 'dtr="true" r1="A1"'}/></c></row>
      ${both ? '<row r="5"><c r="B5"><v>20</v></c></row>' : ""}
    `), context);
    const bytes = await createXlsxWriter(edition)(book, [], context);
    expect(await descriptor(bytes)).toMatchObject(both
      ? { t: "dataTable", ref: "C4:D5", dt2D: "1", r1: "A1", r2: "B1" }
      : { t: "dataTable", ref: "C4:D4", dtr: "1", r1: "A1" });
    const saved = await readXlsx(bytes, context);
    const edited = { ...saved, sheets: saved.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
      cell.row === 2 && cell.column === 2 ? { ...cell, value: { kind: "number" as const, value: 7 } } : cell) })) };
    const result = recalculateWorkbook(edited, context, true).sheets[0]!;
    for (const [row, column, expected] of both ? [[3, 2, 70], [3, 3, 20], [4, 2, 140], [4, 3, 40], [2, 1, 12]] : [[3, 2, 70], [3, 3, 20], [3, 1, 30]])
      expect(result.cells.find(c => c.row === row && c.column === column)?.value).toEqual({ kind: "number", value: expected });
  }
});

it("preserves deleted input bindings instead of turning them into literal results", async () => {
  const book = await readXlsx(await fixture('<row r="4"><c r="C4"><f t="dataTable" ref="C4:C5" del1="true"/></c></row>'), context);
  const bytes = await createXlsxWriter("2008")(book, [], context);
  expect(await descriptor(bytes)).toMatchObject({ t: "dataTable", ref: "C4:C5", del1: "1" });
  const saved = recalculateWorkbook(await readXlsx(bytes, context), context, true);
  for (const row of [3, 4]) expect(saved.sheets[0]!.cells.find(c => c.row === row && c.column === 2)?.value).toEqual({ kind: "error", value: "#REF!" });
});

it.each(['r1="A1"', 'ref="A1:C5" r1="A1"', 'ref="C4:C5" r1="XFE1"', 'ref="C4:D5" dt2D="1" r1="A1"', 'ref="C4:XFD1048576" r1="A1"'])("rejects invalid or oversized tables: %s", async attributes => {
  await expect(readXlsx(await fixture(`<row r="4"><c r="C4"><f t="dataTable" ${attributes}/><v>10</v></c></row>`), context)).rejects.toThrow();
});
