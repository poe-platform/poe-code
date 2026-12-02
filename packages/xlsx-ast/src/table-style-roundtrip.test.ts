import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createZipCodec } from "@poe-code/office-package";
import { parseXml } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 1000, sheets: 4, operations: 100000 } };
const limits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000, maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };
// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0),
// sc/qa/unit/data/xlsx/Book1_custom.xlsx; only revision metadata removed.
const input = new Uint8Array(readFileSync(new URL("../../safe-bash-command-soffice/src/fixtures/custom-table-style.xlsx", import.meta.url)));
for (const edition of ["2006", "2008"] as const) it(`roundtrips custom table styles and namespaced identities (${edition})`, async () => {
  const original = await readXlsx(input, context);
  const records = (book: typeof original) => book.unsupportedRecords?.filter(r => ["dxfs", "tableStyles"].includes(r.kind));
  expect(records(original)?.map(r => r.kind)).toEqual(["dxfs", "tableStyles"]);
  let book = original;
  for (let pass = 0; pass < 2; pass++) {
    const bytes = await createXlsxWriter(edition)(book, [], context);
    const zip = createZipCodec(), archive = await zip.readZipArchive(bytes, limits, context.signal);
    const entry = archive.entries.find(entry => entry.name === "xl/styles.xml")!;
    let text = ""; for await (const chunk of zip.decodeZipEntry(entry, limits, context.signal)) text += new TextDecoder().decode(chunk);
    const root = parseXml(text);
    const tables = root.children.find(n => n.localName === "tableStyles");
    expect(tables).toBeDefined();
    const style = tables!.children[0]!;
    expect(style.attributes.find(a => a.localName === "name")?.value).toBe("Custom_Styles1");
    expect(style.attributes.find(a => a.localName === "uid")?.namespace).toBe("http://schemas.microsoft.com/office/spreadsheetml/2016/revision9");
    expect(style.children.map(n => n.attributes.find(a => a.localName === "dxfId")?.value)).toEqual(["6", "5", "4", "3", "2", "1", "0"]);
    expect(root.children.find(n => n.localName === "dxfs")?.children).toHaveLength(7);
    expect(root.children.indexOf(tables!)).toBeGreaterThan(root.children.findIndex(n => n.localName === "dxfs"));
    book = await readXlsx(bytes, context);
    expect(records(book)).toEqual(records(original));
    const table = (b: typeof book) => b.sheets[0]!.unsupportedRecords?.find(r => r.kind === "table")?.data;
    expect(table(book)).toEqual(table(original));
    expect(book.sheets[0]!.cells.map(c => [c.row, c.column, c.value, c.cachedResult])).toEqual(original.sheets[0]!.cells.map(c => [c.row, c.column, c.value, c.cachedResult]));
  }
});

it("refuses an unbound custom style attribute rather than writing malformed XML", async () => {
  const book = await readXlsx(input, context);
  const records = book.unsupportedRecords!.map(record => {
    if (record.kind !== "tableStyles") return record;
    const data = structuredClone(record.data) as { children: { attributeNamespaces?: unknown }[] };
    delete data.children[0]!.attributeNamespaces;
    return { ...record, data: data as NonNullable<typeof record.data> };
  });
  await expect(createXlsxWriter("2006")({ ...book, unsupportedRecords: records }, [], context)).rejects.toThrow("table style attribute namespace");
});
