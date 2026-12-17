import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createStoredZipArchive } from "@poe-code/office-package/zip-sync";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { createXlsxStreamWriter, createXlsxWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };

for (const fixture of ["embedded-files", "xml-mapped-order"] as const)
it.each(["buffered", "range", "source"])(`reads ordinary cells from ${fixture} (%s)`, async mode => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.xlsx`, import.meta.url))), original = input.slice();
  const source = mode === "buffered" ? input : { size: input.length,
    async read(position: number, maximum: number) { return input.subarray(position, position + Math.min(maximum, 113)); } };
  const diagnostics: string[] = [];
  const importing = { ...context, async diagnostic(value: { message: string }) { diagnostics.push(value.message); } };
  const book = await (mode === "source" ? readXlsx(source, importing, true) : readXlsx(source, importing));
  expect(diagnostics.join("\n")).toContain("conversion would lose");
  expect(("metadata" in book ? book.metadata : book).sheets.length).toBeGreaterThan(0);
  expect(input).toEqual(original);
});

const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
for (const strict of [false, true]) it.each(["oleObject", "package", "tableSingleCells", "oleObjects"])(
  `reads cells without following unsupported object/mapping targets (strict=${strict}, %s)`, async kind => {
    const relationships = strict ? "http://purl.oclc.org/ooxml/officeDocument/relationships" : rel;
    const namespace = strict ? "http://purl.oclc.org/ooxml/spreadsheetml/main" : ns;
    const parts = {
      "_rels/.rels": `<Relationships xmlns="${pkg}"><Relationship Id="w" Type="${relationships}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      "xl/workbook.xml": `<workbook xmlns="${namespace}" xmlns:r="${relationships}"><sheets><sheet name="Data" sheetId="1" r:id="s"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${pkg}"><Relationship Id="s" Type="${relationships}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/worksheets/sheet1.xml": `<worksheet xmlns="${namespace}"><sheetData/>${kind === "oleObjects" ? '<oleObjects><oleObject shapeId="1025"/></oleObjects>' : ""}</worksheet>`,
      "xl/worksheets/_rels/sheet1.xml.rels": `<Relationships xmlns="${pkg}">${kind === "oleObjects" ? "" : `<Relationship Id="o" Type="${relationships}/${kind}" Target="https://example.invalid/object" TargetMode="External"/>`}</Relationships>`
    };
    const input = createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, text]) => [name, new TextEncoder().encode(text)])));
    expect((await readXlsx(input, context)).sheets[0]!.name).toBe("Data");
  });

for (const edition of ["2006", "2008"] as const) it.each([false, true])(
  `ordinary workbooks still save and accept unrelated cell edits (${edition}, edit=%s)`, async edited => {
    const original = { sheets: [{ id: "data", name: "Data", cells: [{ row: 0, column: 0, value: { kind: "string" as const, value: "Invoice" } }] }] };
    const input = await createXlsxWriter(edition)(original, [], context);
    const book = await readXlsx(input, context);
    const editedBook = edited ? { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: [...sheet.cells,
      { row: 9, column: 3, value: { kind: "number" as const, value: 42 } }] })) } : book;
    const saved = await readXlsx(await createXlsxWriter(edition)(editedBook, [], context), context);
    expect(saved.sheets[0]!.cells.map(cell => [cell.row, cell.column, cell.value]))
      .toEqual(editedBook.sheets[0]!.cells.map(cell => [cell.row, cell.column, cell.value]));
  });

it.each(["oleObjects", "MapInfo", "singleXmlCells"])("refuses to save older imported %s metadata after a cell edit", async kind => {
  const record = { source: "xl/worksheets/sheet1.xml", kind, disposition: "retained" as const };
  const book = { sheets: [{ id: "data", name: "Data", cells: [{ row: 9, column: 3, value: { kind: "number" as const, value: 42 } }],
    ...(kind === "MapInfo" ? {} : { unsupportedRecords: [record] }) }], ...(kind === "MapInfo" ? { unsupportedRecords: [record] } : {}) };
  for (const edition of ["2006", "2008"] as const) {
    const chunks: Uint8Array[] = [];
    await expect((async () => {
      for await (const chunk of createXlsxStreamWriter(edition)(book, [], context)) chunks.push(chunk);
    })()).rejects.toMatchObject({ code: "unsupported-feature" });
    expect(chunks).toEqual([]);
  }
});
