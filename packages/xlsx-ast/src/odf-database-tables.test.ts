import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readOdf } from "@poe-code/spreadsheet-format-ods/odf";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createXlsxXml } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { odfDatabaseTables } from "./odf-database-tables.js";
import { createXlsxWriter, createXlsxStreamWriter, readXlsx } from "./xlsx.js";

const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
function fixture(name = "withheader", populated = false, attributes = "", end = "F13", children = "") {
  const cell = (value: string) => `<table:table-cell office:value-type="string"><text:p>${value}</text:p></table:table-cell>`;
  return createStoredZipArchive({ mimetype: new TextEncoder().encode("application/vnd.oasis.opendocument.spreadsheet"),
    "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.2"><office:body><office:spreadsheet><table:table table:name="Sheet1"><table:table-row/><table:table-row><table:table-cell/>${populated ? ["Item", "Qty", "Price", "Total", "Note"].map(cell).join("") : ""}</table:table-row><table:table-row><table:table-cell/>${cell("Tea")}</table:table-row></table:table>${name ? `<table:database-ranges><table:database-range table:name="${name}" table:target-range-address="Sheet1.B2:Sheet1.${end}" ${attributes}>${children}</table:database-range></table:database-ranges>` : ""}</office:spreadsheet></office:body></office:document-content>`) });
}
for (const populated of [false, true]) it(`exports ODS database tables and stream parity (populated: ${populated})`, async () => {
  const book = await readOdf(fixture("withheader", populated, populated ? 'table:display-filter-buttons="false"' : ""), context);
  const output = await createXlsxWriter("2008")(book, [], context);
  const entries = readZipArchiveEntries(output), decode = (path: string) => new TextDecoder().decode(entries.get(path));
  const path = [...entries.keys()].find(path => path.startsWith("xl/tables/"));
  expect(path).toBeDefined();
  const table = decode(path!);
  expect(table).toContain('name="withheader"');
  expect(table).toContain('displayName="withheader"');
  expect(table).toContain('ref="B2:F13"');
  expect(table).toContain('headerRowCount="1"');
  expect(table).not.toContain("autoFilter");
  for (const name of populated ? ["Item", "Qty", "Price", "Total", "Note"] : ["Column1", "Column2", "Column3", "Column4", "Column5"]) expect(table).toContain(`name="${name}"`);
  expect(decode("xl/worksheets/sheet1.xml")).toContain("tablePart");
  expect(decode("xl/worksheets/_rels/sheet1.xml.rels")).toContain(path!.slice(3));
  expect(decode("[Content_Types].xml")).toContain(path!);
  expect((await readXlsx(output, context)).sheets[0]!.cells.find(c => c.row === 2 && c.column === 1)?.value).toEqual({ kind: "string", value: "Tea" });
  const chunks: Uint8Array[] = [];
  for await (const chunk of createXlsxStreamWriter("2008")({ metadata: { ...book, sheets: book.sheets.map(s => ({ ...s, cells: [] })) }, async *cells() { yield* book.sheets[0]!.cells; } }, [], context)) chunks.push(chunk);
  expect(Buffer.concat(chunks)).toEqual(Buffer.from(output));
});
it("honors rename, removal, no-header semantics and tall sparse ranges", async () => {
  for (const name of ["qa_database", ""]) {
    const book = await readOdf(fixture(name, false, 'table:contains-header="false"', "F1048576"), context);
    const entries = readZipArchiveEntries(await createXlsxWriter("2008")(book, [], context));
    const tables = [...entries].filter(([path]) => path.startsWith("xl/tables/"));
    expect(tables).toHaveLength(name ? 1 : 0);
    if (name) {
      const table = new TextDecoder().decode(tables[0]![1]);
      expect(table).toContain('name="qa_database"');
      expect(table).toContain('headerRowCount="0"');
      expect(table).toContain('ref="B2:F1048576"');
    }
  }
});
it("rejects unsupported database orientation instead of losing its definition", async () => {
  const book = await readOdf(fixture("withheader", false, 'table:orientation="column"'), context);
  await expect(createXlsxWriter("2008")(book, [], context)).rejects.toThrow("database");
});
it("preserves explicit buttons, bounds column work, and rejects unknown semantics", async () => {
  const book = await readOdf(fixture("withheader", true, 'table:display-filter-buttons="true"'), context);
  const entries = readZipArchiveEntries(await createXlsxWriter("2008")(book, [], context));
  const table = [...entries].find(([path]) => path.startsWith("xl/tables/"))!;
  expect(new TextDecoder().decode(table[1])).toContain('<autoFilter ref="B2:F13"/>');
  const wide = await readOdf(fixture("withheader", false, "", "XFD1048576"), context);
  await expect(createXlsxWriter("2008")(wide, [], { ...context, limits: { ...context.limits, workbookNodes: 100 } })).rejects.toThrow("limit");
  const unknown = await readOdf(fixture("withheader", false, 'table:contains-footer="true"'), context);
  await expect(createXlsxWriter("2008")(unknown, [], context)).rejects.toThrow("database");
});

for (const order of ["ascending", "descending"]) it(`keeps cells and table properties when omitting saved ${order} sorts`, async () => {
  const imported = await readOdf(fixture("withheader", true, 'table:display-filter-buttons="true"', "F13",
    `<table:sort table:case-sensitive="false"><table:sort-by table:field-number="1" table:data-type="automatic" table:order="${order}"/><table:sort-by table:field-number="2" table:data-type="text"/></table:sort>`), context);
  const book = { ...imported, sheets: imported.sheets.map(sheet => ({ ...sheet, cells: [...sheet.cells,
    ...[3, 1, 2].map((value, index) => ({ row: index + 2, column: 2, value: { kind: "number" as const, value } }))] })) };
  const output = await createXlsxWriter("2008")(book, [], context);
  const entries = readZipArchiveEntries(output);
  const table = new TextDecoder().decode([...entries].find(([path]) => path.startsWith("xl/tables/"))![1]);
  expect(table).toContain('displayName="withheader"');
  expect(table).toContain('headerRowCount="1"');
  expect(table).toContain('<autoFilter ref="B2:F13"/>');
  expect(table).toContain('name="Item"');
  expect(table).not.toContain("sortState");
  const values = (cells: typeof imported.sheets[0]["cells"]) => cells.map(({ row, column, value }) => ({ row, column, value })).sort((a, b) => a.row - b.row || a.column - b.column);
  expect(values((await readXlsx(output, context)).sheets[0]!.cells)).toEqual(values(book.sheets[0]!.cells));
  const chunks: Uint8Array[] = [];
  for await (const chunk of createXlsxStreamWriter("2008")({ metadata: { ...book, sheets: book.sheets.map(s => ({ ...s, cells: [] })) }, async *cells() { yield* book.sheets[0]!.cells; } }, [], context)) chunks.push(chunk);
  expect(Buffer.concat(chunks)).toEqual(Buffer.from(output));
});
for (const child of [{ name: "subtotal-rules", namespace: "urn:oasis:names:tc:opendocument:xmlns:table:1.0" },
  { name: "sort", namespace: "urn:foreign" }]) it(`rejects unsupported database children: ${child.namespace}:${child.name}`, async () => {
  const book = await readOdf(fixture("withheader", true), context);
  const namespace = "urn:oasis:names:tc:opendocument:xmlns:table:1.0";
  await expect(createXlsxWriter("2008")({ ...book, unsupportedRecords: [{ source: "Gnumeric_OpenCalc:openoffice", kind: "database-ranges", disposition: "retained",
    data: { xml: { name: "database-ranges", namespace, children: [{ name: "database-range", namespace,
      attributes: { name: "withheader", "target-range-address": "Sheet1.B2:Sheet1.F13" }, children: [child] }] } } }] }, [], context)).rejects.toThrow("database");
});
it("charges saved sort metadata against the export work limit", async () => {
  const book = await readOdf(fixture("withheader", true, "", "F13",
    `<table:sort>${'<table:sort-by table:field-number="1"/>'.repeat(100)}</table:sort>`), context);
  const limited = { ...context, limits: { ...context.limits, workbookWork: 1000 } };
  const control = await readOdf(fixture("withheader", true), context);
  expect(() => odfDatabaseTables(control, limited, createXlsxXml(limited).charge)).not.toThrow();
  expect(() => odfDatabaseTables(book, limited, createXlsxXml(limited).charge)).toThrow("work limit");
});
