import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 10000, sheets: 10, operations: 1000000 } };
const fixture = () => readFile(new URL("./fixtures/regional-sales-pivot.xlsx", import.meta.url));
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
const element = (node: XmlElement, name: string) => node.children.find(n => n.localName === name)!;
function part(parts: Map<string, Uint8Array>, name: string): XmlElement {
  expect(parts.has(name), name).toBe(true);
  return parseXml(new TextDecoder().decode(parts.get(name)!));
}
function linked(parts: Map<string, Uint8Array>, source: string, id: string | undefined, type: string): string {
  const slash = source.lastIndexOf("/"), rels = part(parts, source.slice(0, slash + 1) + "_rels/" + source.slice(slash + 1) + ".rels");
  const relation = rels.children.find(r => attribute(r, "Id") === id)!;
  expect(relation).toBeDefined();
  expect(attribute(relation, "Type")).toBe("http://schemas.openxmlformats.org/officeDocument/2006/relationships/" + type);
  return new URL(attribute(relation, "Target")!, "https://package/" + source).pathname.slice(1);
}
function content(node: XmlElement): unknown {
  return { name: node.localName, namespace: node.namespace, attributes: Object.fromEntries(node.attributes
    .filter(a => a.namespace !== "http://www.w3.org/2000/xmlns/" && a.localName !== "numFmtId")
    .map(a => [a.name, a.value])), text: node.text, children: node.children.map(content) };
}
for (const edition of ["2006", "2008"] as const) it(`preserves a refreshable regional pivot and its complete cache through repeated ${edition} saves`, async () => {
  let bytes = await fixture();
  const original = readZipArchiveEntries(bytes);
  for (let pass = 0; pass < 2; pass++) {
    const book = await readXlsx(bytes, context), diagnostics: string[] = [];
    const edited = { ...book, sheets: book.sheets.map((sheet, index) => index ? sheet : { ...sheet,
      cells: sheet.cells.map(cell => cell.row === 1 && cell.column === 2 ? { ...cell, value: { kind: "number" as const, value: 140 } } : cell) }) };
    bytes = Buffer.from(await createXlsxWriter(edition)(edited, [], { ...context, diagnostic: async d => { diagnostics.push(d.message); } }));
    const saved = readZipArchiveEntries(bytes), workbook = part(saved, "xl/workbook.xml");
    const caches = element(workbook, "pivotCaches");
    expect(caches).toBeDefined();
    expect(caches.children).toHaveLength(1);
    const cachePath = linked(saved, "xl/workbook.xml", attribute(caches.children[0]!, "id"), "pivotCacheDefinition");
    const cache = part(saved, cachePath);
    expect(content(cache)).toEqual(content(part(original, "xl/pivotCache/pivotCacheDefinition1.xml")));
    const recordsPath = linked(saved, cachePath, attribute(cache, "id"), "pivotCacheRecords");
    expect(content(part(saved, recordsPath))).toEqual(content(part(original, "xl/pivotCache/pivotCacheRecords1.xml")));
    const tablePath = linked(saved, "xl/worksheets/sheet2.xml", "pivot1", "pivotTable");
    const table = part(saved, tablePath);
    expect(content(table)).toEqual(content(part(original, "xl/pivotTables/pivotTable1.xml")));
    expect(attribute(table, "cacheId")).toBe(attribute(caches.children[0]!, "cacheId"));
    expect(linked(saved, tablePath, "rId1", "pivotCacheDefinition")).toBe(cachePath);
    const formatId = attribute(element(table, "dataFields").children[0]!, "numFmtId");
    expect(formatId).toBe("0"); // The source custom ID 164 denotes the built-in General format.
    const types = part(saved, "[Content_Types].xml");
    for (const [path, type] of [[tablePath, "pivotTable"], [cachePath, "pivotCacheDefinition"], [recordsPath, "pivotCacheRecords"]]) {
      expect(attribute(types.children.find(n => attribute(n, "PartName") === "/" + path)!, "ContentType"))
        .toBe(`application/vnd.openxmlformats-officedocument.spreadsheetml.${type}+xml`);
    }
    expect((await readXlsx(bytes, context)).sheets[0]!.cells.find(c => c.row === 1 && c.column === 2)?.value).toEqual({ kind: "number", value: 140 });
    expect(diagnostics.filter(message => message.toLowerCase().includes("pivot"))).toEqual([]);
  }
});
it("keeps refresh-on-load and layout when the pivot report has no cached cells", async () => {
  const original = readZipArchiveEntries(await fixture()), encoder = new TextEncoder(), decoder = new TextDecoder();
  const cache = "xl/pivotCache/pivotCacheDefinition1.xml";
  original.set(cache, encoder.encode(decoder.decode(original.get(cache)).replace('recordCount="2"', 'refreshOnLoad="1" enableRefresh="1" recordCount="2"')));
  const book = await readXlsx(createStoredZipArchive(Object.fromEntries(original)), context);
  const saved = readZipArchiveEntries(await createXlsxWriter("2008")({ ...book, sheets: book.sheets.map((s, i) => i ? { ...s, cells: [] } : s) }, [], context));
  const caches = element(part(saved, "xl/workbook.xml"), "pivotCaches");
  expect(caches).toBeDefined();
  const target = linked(saved, "xl/workbook.xml", attribute(caches.children[0]!, "id"), "pivotCacheDefinition");
  expect(attribute(part(saved, target), "refreshOnLoad")).toBe("1");
  expect(attribute(part(saved, target), "enableRefresh")).toBe("1");
  expect(part(saved, linked(saved, "xl/worksheets/sheet2.xml", "pivot1", "pivotTable")).localName).toBe("pivotTableDefinition");
});
it("shares a cache across pivot sheets and retains pivot-only custom formats", async () => {
  const original = readZipArchiveEntries(await fixture()), encoder = new TextEncoder(), decoder = new TextDecoder();
  const styles = "xl/styles.xml";
  original.set(styles, encoder.encode(decoder.decode(original.get(styles)).replace('formatCode="General"', 'formatCode="0.0000&quot; units&quot;"')));
  const book = await readXlsx(createStoredZipArchive(Object.fromEntries(original)), context), pivot = book.sheets[1]!;
  const copy = { ...pivot, id: "copy", name: "Copy", cells: [], unsupportedRecords: pivot.unsupportedRecords!.map(record => {
    if (record.kind !== "pivotTableDefinition") return record;
    const data = record.data as { xml: string };
    return { ...record, data: { ...data, xml: data.xml.replace('name="PivotTable1"', 'name="PivotCopy"') } };
  }) };
  const saved = readZipArchiveEntries(await createXlsxWriter("2008")({ ...book, sheets: [book.sheets[0]!, { ...pivot, cells: [] }, copy] }, [], context));
  const caches = element(part(saved, "xl/workbook.xml"), "pivotCaches");
  expect(caches.children).toHaveLength(1);
  const cache = linked(saved, "xl/workbook.xml", attribute(caches.children[0]!, "id"), "pivotCacheDefinition");
  const tables: string[] = [];
  for (const index of [2, 3]) {
    const sheet = `xl/worksheets/sheet${index}.xml`;
    const table = linked(saved, sheet, "pivot1", "pivotTable");
    tables.push(table);
    expect(linked(saved, table, "rId1", "pivotCacheDefinition")).toBe(cache);
    const id = attribute(element(part(saved, table), "dataFields").children[0]!, "numFmtId");
    const format = element(part(saved, styles), "numFmts").children.find(n => attribute(n, "numFmtId") === id)!;
    expect(attribute(format, "formatCode")).toBe('0.0000" units"');
  }
  expect(new Set(tables).size).toBe(2);
});
it("keeps a refresh-on-load cache with no stored records", async () => {
  const original = readZipArchiveEntries(await fixture()), encoder = new TextEncoder(), decoder = new TextDecoder();
  const cache = "xl/pivotCache/pivotCacheDefinition1.xml";
  original.set(cache, encoder.encode(decoder.decode(original.get(cache)).replace('r:id="rId1"', 'refreshOnLoad="1" saveData="0"')));
  original.delete("xl/pivotCache/_rels/pivotCacheDefinition1.xml.rels");
  original.delete("xl/pivotCache/pivotCacheRecords1.xml");
  const book = await readXlsx(createStoredZipArchive(Object.fromEntries(original)), context);
  const saved = readZipArchiveEntries(await createXlsxWriter("2008")(book, [], context));
  const caches = element(part(saved, "xl/workbook.xml"), "pivotCaches");
  const target = linked(saved, "xl/workbook.xml", attribute(caches.children[0]!, "id"), "pivotCacheDefinition");
  expect(attribute(part(saved, target), "refreshOnLoad")).toBe("1");
  expect(attribute(part(saved, target), "saveData")).toBe("0");
  expect(attribute(part(saved, target), "id")).toBeUndefined();
  expect([...saved.keys()].some(name => name.includes("pivotCacheRecords"))).toBe(false);
});
it("rejects an external pivot cache-record relationship without opening the target", async () => {
  const original = readZipArchiveEntries(await fixture()), encoder = new TextEncoder(), decoder = new TextDecoder();
  const rels = "xl/pivotCache/_rels/pivotCacheDefinition1.xml.rels";
  original.set(rels, encoder.encode(decoder.decode(original.get(rels)).replace('Target="pivotCacheRecords1.xml"', 'Target="https://example.test/cache.xml" TargetMode="External"')));
  await expect(readXlsx(createStoredZipArchive(Object.fromEntries(original)), context)).rejects.toThrow("pivot metadata or relationship");
});

for (const edition of ["2006", "2008"] as const) it(`rewrites revision-tagged filters without losing the pivot (${edition})`, async () => {
  const original = readZipArchiveEntries(await readFile(new URL("./fixtures/pivot-filter-revision.xlsx", import.meta.url)));
  const book = await readXlsx(createStoredZipArchive(Object.fromEntries(original)), context);
  const bytes = await createXlsxWriter(edition)(book, [], context);
  const saved = readZipArchiveEntries(bytes), reopened = await readXlsx(bytes, context);
  expect(reopened.sheets.map(sheet => sheet.name)).toEqual(["Sheet2", "Sheet1"]);
  expect(reopened.sheets.map(sheet => sheet.cells.map(cell => cell.value))).toEqual(book.sheets.map(sheet => sheet.cells.map(cell => cell.value)));
  const filter = element(part(saved, "xl/worksheets/sheet2.xml"), "autoFilter");
  expect(attribute(filter, "ref")).toBe("A1:C7");
  expect(filter.attributes.some(a => a.localName === "uid")).toBe(false);
  const caches = element(part(saved, "xl/workbook.xml"), "pivotCaches");
  const cache = linked(saved, "xl/workbook.xml", attribute(caches.children[0]!, "id"), "pivotCacheDefinition");
  const table = linked(saved, "xl/worksheets/sheet1.xml", "pivot1", "pivotTable");
  expect(content(part(saved, table))).toEqual(content(part(original, "xl/pivotTables/pivotTable1.xml")));
  expect(content(part(saved, cache))).toEqual(content(part(original, "xl/pivotCache/pivotCacheDefinition1.xml")));
  expect(linked(saved, table, "rId1", "pivotCacheDefinition")).toBe(cache);
  const records = linked(saved, cache, attribute(part(saved, cache), "id"), "pivotCacheRecords");
  expect(content(part(saved, records))).toEqual(content(part(original, "xl/pivotCache/pivotCacheRecords1.xml")));
});

it.each([
  ["revision", "http://schemas.microsoft.com/office/spreadsheetml/2014/revision", "uid", true],
  ["xr", "urn:unknown", "uid", false],
  ["xr", "http://schemas.microsoft.com/office/spreadsheetml/2014/revision", "other", false],
  ["r", "http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id", false]
])("handles filter attribute %s:%s/%s by namespace and local name", async (prefix, namespace, name, supported) => {
  const original = readZipArchiveEntries(await readFile(new URL("./fixtures/pivot-filter-revision.xlsx", import.meta.url)));
  const path = "xl/worksheets/sheet2.xml";
  const source = new TextDecoder().decode(original.get(path));
  const start = source.indexOf("<autoFilter ");
  const filter = source.slice(start).replace("<autoFilter ", `<autoFilter xmlns:${prefix}="${namespace}" `)
    .replace("xr:uid=", `${prefix}:${name}=`);
  original.set(path, new TextEncoder().encode(source.slice(0, start) + filter));
  const book = await readXlsx(createStoredZipArchive(Object.fromEntries(original)), context);
  const output = createXlsxWriter("2006")(book, [], context);
  if (supported) await expect(output).resolves.toBeInstanceOf(Uint8Array);
  else await expect(output).rejects.toThrow("XLSX metadata namespace or relationship");
});
