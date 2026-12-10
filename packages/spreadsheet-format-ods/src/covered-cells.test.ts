import { expect, it } from "vitest";
import { createZipCodec } from "@poe-code/office-package";
import { createStoredZipArchive } from "@poe-code/office-package/zip-sync";
import { createEngine, defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createOdfWriter, readOdf, readOdfWorkbookSource } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }, own() {} };
async function fixture(repeat = 2) {
  const xml = `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><office:body><office:spreadsheet><table:table table:name="Data"><table:table-row><table:table-cell table:number-columns-spanned="3" office:value-type="float" office:value="1"/><table:covered-table-cell table:number-columns-repeated="${repeat}" office:value-type="float" office:value="4.5"/><table:covered-table-cell table:number-columns-repeated="16000"/></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`;
  const zip = createZipCodec(), limits = { maxArchiveBytes: 100000, maxEntryBytes: 100000, maxTotalBytes: 100000, maxMembers: 10, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 100000, chunkSize: 4096 };
  const entry = await zip.makeZipEntry("content.xml", new TextEncoder().encode(xml), { modified: new Date(0), mode: 0o644, directory: false, symlink: false, compression: "deflate" }, limits, context.signal);
  return zip.writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, context.signal);
}

it("imports covered values through resident and stored readers without expanding empty runs", async () => {
  const bytes = await fixture(), book = await readOdf(bytes, context);
  expect(book.sheets[0]!.cells.map(c => [c.column, c.value])).toEqual([
    [0, { kind: "number", value: 1 }], [1, { kind: "number", value: 4.5 }], [2, { kind: "number", value: 4.5 }]
  ]);
  expect(book.sheets[0]!.merges).toEqual([{ startRow: 0, endRow: 0, startColumn: 0, endColumn: 2 }]);
  const engine = createEngine({ workingFiles: { fs: createMemoryFuseFileSystem(), directory: "/", cacheBytes: 16384 }, codecs: [{ id: "ods", description: "ODS", extensions: [], async readSource(input, ctx) {
    const source = await readOdfWorkbookSource(input, ctx);
    if (!source || !("metadata" in source)) throw new Error("Expected stored source");
    const cells = [];
    for await (const cell of source.cells("Data")) cells.push(cell);
    expect(cells).toEqual(book.sheets[0]!.cells);
    return source.metadata;
  } }] });
  try { await engine.readWorkbook({ kind: "range", source: { size: bytes.length, async read(position, length) { return bytes.subarray(position, position + length); } } }, { importType: "ods" }, { signal: context.signal }); }
  finally { await engine.dispose(); }
});

it("charges repeated covered values against the cell limit", async () => {
  await expect(readOdf(await fixture(), { ...context, limits: { ...context.limits, cells: 2 } })).rejects.toThrow();
});

it("keeps explicit empty covered styles compact through resident and stored readers", async () => {
  const bytes = createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0"><office:automatic-styles><number:date-style style:name="date"><number:year number:style="long"/></number:date-style><style:style style:name="box" style:family="table-cell" style:data-style-name="date"><style:table-cell-properties fo:border="0.74pt solid #000000"/></style:style></office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Data"><table:table-row table:number-rows-repeated="1048576"><table:covered-table-cell table:style-name="box" table:number-columns-repeated="16384"/></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`) });
  const book = await readOdf(bytes, { ...context, limits: { ...context.limits, cells: 1 } });
  expect(book.sheets[0]!.cells).toEqual([]);
  const records = book.sheets[0]!.unsupportedRecords!.filter(record => record.kind === "covered-table-cell");
  expect(records).toHaveLength(1);
  expect(records[0]!.data).toMatchObject({ row: 0, column: 0, rows: 1048576, columns: 16384, format: "yyyy", style: { gnumeric: expect.anything() } });
  const engine = createEngine({ workingFiles: { fs: createMemoryFuseFileSystem(), directory: "/", cacheBytes: 16384 }, codecs: [{ id: "ods", description: "ODS", extensions: [], async readSource(input, ctx) {
    const source = await readOdfWorkbookSource(input, ctx);
    if (!source || !("metadata" in source)) throw new Error("Expected stored source");
    expect(source.metadata.sheets[0]!.unsupportedRecords!.filter(record => record.kind === "covered-table-cell")).toEqual(records);
    for await (const cell of source.cells("Data")) expect.fail(`Unexpected cell ${cell.row}:${cell.column}`);
    return source.metadata;
  } }] });
  try { await engine.readWorkbook({ kind: "range", source: { size: bytes.length, async read(position, length) { return bytes.subarray(position, position + length); } } }, { importType: "ods" }, { signal: context.signal }); }
  finally { await engine.dispose(); }
});

it.each(["strict", "extended"] as const)("preserves covered data in %s ODF output", async edition => {
  const book = { sheets: [{ id: "Data", name: "Data", cells: [1, 4.5, 6].map((value, column) => ({ row: 0, column, value: { kind: "number" as const, value } })), merges: [{ startRow: 0, endRow: 0, startColumn: 0, endColumn: 2 }] }] };
  const result = await readOdf(await createOdfWriter(edition)(book, [], context), context);
  expect(result.sheets[0]!.cells.map(c => c.value)).toEqual(book.sheets[0]!.cells.map(c => c.value));
  expect(result.sheets[0]!.merges).toEqual(book.sheets[0]!.merges);
});
