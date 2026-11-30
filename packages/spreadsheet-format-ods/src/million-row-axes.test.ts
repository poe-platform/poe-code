import { expect, it } from "vitest";
import { createZipCodec } from "@poe-code/office-package";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readOdf } from "./odf.js";

it("keeps million-row metadata compact without losing sizes, hidden rows or formulas", async () => {
  const signal = new AbortController().signal;
  const xml = `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0">
    <office:automatic-styles><style:style style:name="row" style:family="table-row"><style:table-row-properties style:row-height="0.25in"/></style:style></office:automatic-styles>
    <office:body><office:spreadsheet><table:table table:name="Data">
      <table:table-row><table:table-cell table:formula="of:=1+1" office:value-type="float" office:value="2"/></table:table-row>
      <table:table-row table:style-name="row" table:visibility="collapse" table:number-rows-repeated="1048574"><table:table-cell table:number-columns-repeated="1024"/></table:table-row>
      <table:table-row table:style-name="row"><table:table-cell/></table:table-row>
    </table:table></office:spreadsheet></office:body></office:document-content>`;
  const zip = createZipCodec(), limits = { maxArchiveBytes: 100000, maxEntryBytes: 100000, maxTotalBytes: 100000, maxMembers: 10,
    maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 100000, chunkSize: 4096 };
  const entry = await zip.makeZipEntry("content.xml", new TextEncoder().encode(xml),
    { modified: new Date(0), mode: 0o644, directory: false, symlink: false, compression: "deflate" }, limits, signal);
  const bytes = await zip.writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal);
  const book = await readOdf(bytes, { signal, limits: { ...defaultSsconvertLimits, workbookNodes: 10000 }, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" } });
  const sheet = book.sheets[0]!;
  expect(sheet.rows).toHaveLength(2);
  expect(sheet.rows![0]).toMatchObject({ index: 1, repetitions: 1048574, sizePoints: 18, hidden: true });
  expect(sheet.rows![1]).toMatchObject({ index: 1048575, sizePoints: 18 });
  expect(sheet.cells).toHaveLength(1);
  expect(sheet.cells[0]).toMatchObject({ formula: "=1+1", value: { kind: "number", value: 2 } });
});

it("round-trips repeated axes across populated rows without expanding the empty tail", async () => {
  const { createOdfWriter } = await import("./odf.js");
  const context = { signal: new AbortController().signal, limits: { ...defaultSsconvertLimits, workbookNodes: 10000 }, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" } };
  const bytes = await createOdfWriter("strict")({ sheets: [{ id: "s", name: "Data", size: { rows: 1048576, columns: 1024 },
    rows: [{ index: 1, repetitions: 1048574, sizePoints: 18, hidden: true }],
    columns: [{ index: 0, repetitions: 1024, sizePoints: 24 }],
    cells: [{ row: 500000, column: 3, value: { kind: "number", value: 42 } }] }] }, [], context);
  const sheet = (await readOdf(bytes, context)).sheets[0]!;
  expect(sheet.rows!.length).toBeLessThan(8);
  expect(sheet.columns).toHaveLength(1);
  expect(sheet.columns![0]).toMatchObject({ index: 0, repetitions: 1024, sizePoints: 24 });
  for (const index of [1, 499999, 500000, 500001, 1048574]) {
    expect(sheet.rows!.find(row => row.index <= index && index < row.index + (row.repetitions ?? 1)))
      .toMatchObject({ sizePoints: 18, hidden: true });
  }
  expect(sheet.rows!.some(row => row.index <= 1048575 && 1048575 < row.index + (row.repetitions ?? 1))).toBe(false);
  expect(sheet.cells).toMatchObject([{ row: 500000, column: 3, value: { kind: "number", value: 42 } }]);
});
