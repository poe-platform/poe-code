import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { createXlsxStreamWriter, createXlsxWriter, readXlsx } from "./xlsx.js";

const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
async function input(remove: readonly string[] = [], replace?: readonly [string, string]) {
  const parts = readZipArchiveEntries(await readFile(new URL("./fixtures/table-revision.xlsx", import.meta.url)));
  let xml = new TextDecoder().decode(parts.get("xl/tables/table1.xml"));
  const root = parseXml(xml);
  const visit = (node: typeof root) => {
    for (const a of node.attributes) if (remove.includes(a.name)) xml = xml.replace(` ${a.name}="${a.value}"`, "");
    node.children.forEach(visit);
  };
  visit(root);
  if (replace) xml = xml.split(replace[0]).join(replace[1]);
  parts.set("xl/tables/table1.xml", new TextEncoder().encode(xml));
  return createStoredZipArchive(Object.fromEntries(parts));
}
for (const edition of ["2006", "2008"] as const) {
  it.each([{ remove: [] }, { remove: ["xr3:uid"] }, { remove: ["xr:uid"] }, { remove: ["xr3:uid", "xr:uid", "mc:Ignorable"] }])(
    `rewrites table revision annotations in ${edition}, removing $remove`, async ({ remove }) => {
      const book = await readXlsx(await input(remove), context);
      const bytes = await createXlsxWriter(edition)(book, [], context);
      const parts = readZipArchiveEntries(bytes);
      for (const [name, content] of parts) if (name.endsWith(".xml")) expect(() => parseXml(new TextDecoder().decode(content)), name).not.toThrow();
      const table = parseXml(new TextDecoder().decode(parts.get("xl/tables/table1-1.xml")));
      expect(table.attributes.find(a => a.name === "name")?.value).toBe("Table1");
      expect(table.attributes.some(a => a.name.includes(":"))).toBe(false);
      const reopened = await readXlsx(bytes, context);
      expect(reopened.sheets[0]!.cells.find(cell => cell.row === 10 && cell.column === 3)).toMatchObject({
        formula: "=subtotal(109,Table1[Age])", cachedResult: { kind: "number", value: 382 } });
      expect(reopened.sheets[0]!.cells.map(({ row, column, value, formula }) => ({ row, column, value, formula })))
        .toEqual(book.sheets[0]!.cells.map(({ row, column, value, formula }) => ({ row, column, value, formula })));
      const chunks = [];
      for await (const chunk of createXlsxStreamWriter(edition)(book, [], context)) chunks.push(chunk);
      expect(Buffer.concat(chunks)).toEqual(Buffer.from(bytes));
    });
}
it.each([
  ["xr:", "revision:"],
  ["xr3:", "columnRevision:"]
])("recognizes namespace aliases %s", async (from, to) => {
  // Rename declarations as well as qualified attributes.
  const bytes = await input([], [from.slice(0, -1), to.slice(0, -1)]);
  await expect(createXlsxWriter("2008")(await readXlsx(bytes, context), [], context)).resolves.toBeInstanceOf(Uint8Array);
});
it.each([
  ["http://schemas.microsoft.com/office/spreadsheetml/2014/revision", "urn:unknown"],
  ["http://schemas.microsoft.com/office/spreadsheetml/2016/revision3", "urn:unknown"],
  ["xr:uid", "xr:other"],
  ["xr3:uid", "xr3:other"],
  ["http://schemas.microsoft.com/office/spreadsheetml/2014/revision", "http://schemas.openxmlformats.org/officeDocument/2006/relationships"]
])("refuses unsupported table attributes: %s -> %s", async (from, to) => {
  const book = await readXlsx(await input([], [from, to]), context);
  await expect(createXlsxWriter("2008")(book, [], context)).rejects.toThrow("XLSX metadata namespace or relationship");
});
it("rejects a table-root relationship instead of emitting an unbound prefix", async () => {
  const bytes = await input(["xr:uid", "xr3:uid", "mc:Ignorable"], ['displayName="Table1"',
    'displayName="Table1" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="missing"']);
  const book = await readXlsx(bytes, context);
  await expect(createXlsxWriter("2008")(book, [], context)).rejects.toThrow("XLSX metadata namespace or relationship");
});
