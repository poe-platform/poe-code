import { expect, it } from "vitest";
import { createZipCodec } from "@poe-code/office-package";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { readOdf } from "./odf.js";

it("resolves sparse ODS references in the Calc grid without materializing its tail", async () => {
  const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } };
  const formulas = ["SUM([.A$1:.A$65536])", "SUM([.A$1:.A$65537])", "SUM([.A$1:.A$1048576])", "[.A65537]", "[.IW1]", "[.$XFD$1048576]"];
  const xml = `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><office:body><office:spreadsheet><table:table table:name="Data"><table:table-row><table:table-cell office:value-type="float" office:value="285"/>${formulas.map(formula => `<table:table-cell table:formula="of:=${formula}"/>`).join("")}</table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`;
  const zip = createZipCodec(), limits = { maxArchiveBytes: 100000, maxEntryBytes: 100000, maxTotalBytes: 100000,
    maxMembers: 10, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 100000, chunkSize: 4096 };
  const entry = await zip.makeZipEntry("content.xml", new TextEncoder().encode(xml),
    { modified: new Date(0), mode: 0o644, directory: false, symlink: false, compression: "deflate" }, limits, context.signal);
  const bytes = await zip.writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, context.signal);
  const original = bytes.slice(), book = await readOdf(bytes, context), sheet = book.sheets[0]!;
  expect(sheet.size).toEqual({ rows: 1048576, columns: 16384 });
  expect(sheet.cells).toHaveLength(7);
  expect(sheet.rows).toHaveLength(0);
  expect(sheet.columns).toHaveLength(0);
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual([285, 285, 285, 285, 0, 0, 0].map(value => ({ kind: "number", value })));
  expect(bytes).toEqual(original);
});
