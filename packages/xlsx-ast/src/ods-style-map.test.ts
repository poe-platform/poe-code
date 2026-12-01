import { expect, it } from "vitest";
import { createZipCodec } from "@poe-code/office-package";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { readOdf } from "@poe-code/spreadsheet-format-ods/odf";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const limits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000,
  maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:calcext="urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0"';
const targets = '<table:table-row/><table:table-row table:number-rows-repeated="2"><table:table-cell/><table:table-cell table:style-name="Child" table:number-columns-repeated="2" office:value-type="float" office:value="1"/></table:table-row>';
async function convert(align: boolean, extension = "", condition = "cell-content()&gt;0", cells = targets, cellLimit = defaultSsconvertLimits.cells) {
  const codec = createZipCodec(), entries = [], diagnostics: string[] = [];
  const ctx = { ...context, limits: { ...context.limits, cells: cellLimit }, async diagnostic(d: { message: string }) { diagnostics.push(d.message); } };
  for (const [name, xml] of Object.entries({
    "styles.xml": `<office:document-styles ${namespaces}><office:styles><style:style style:name="Highlight" style:family="table-cell"><style:table-cell-properties fo:background-color="#00ff00"/>${align ? '<style:paragraph-properties fo:text-align="center"/>' : ""}</style:style></office:styles></office:document-styles>`,
    "content.xml": `<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Conditional" style:family="table-cell"><style:map style:condition="${condition}" style:apply-style-name="Highlight" style:base-cell-address="Sheet1.A1"/></style:style><style:style style:name="Child" style:family="table-cell" style:parent-style-name="Conditional"/></office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Sheet1">${cells}${extension}</table:table></office:spreadsheet></office:body></office:document-content>`
  })) entries.push(await codec.makeZipEntry(name, new TextEncoder().encode(xml),
    { modified: new Date("2000-01-01Z"), mode: 0o644, directory: false, symlink: false, compression: "deflate" }, limits, ctx.signal));
  const book = await readOdf(await codec.writeZipArchive({ entries, comment: new Uint8Array() }, limits, ctx.signal), ctx);
  const output = await createXlsxWriter("2008")(book, [], ctx);
  const archive = await codec.readZipArchive(output, limits, ctx.signal);
  const parts = new Map<string, string>();
  for (const entry of archive.entries) {
    let text = ""; const decoder = new TextDecoder();
    for await (const chunk of codec.decodeZipEntry(entry, limits, ctx.signal)) text += decoder.decode(chunk, { stream: true });
    parts.set(entry.name, text + decoder.decode());
  }
  return { parts, diagnostics, output };
}
for (const align of [false, true]) it(`exports inherited map-only comparisons and named styles (alignment=${align})`, async () => {
  const { parts, diagnostics } = await convert(align);
  expect(parts.get("xl/worksheets/sheet1.xml")).toContain('conditionalFormatting sqref="B2:C3"');
  expect(parts.get("xl/worksheets/sheet1.xml")).toContain('operator="greaterThan"><formula>0</formula>');
  expect(parts.get("xl/styles.xml")).toContain('<dxfs count="1">');
  expect(parts.get("xl/styles.xml")).toContain('rgb="FF00FF00"');
  if (align) expect(parts.get("xl/styles.xml")).toContain('<alignment horizontal="center"/>');
  expect(diagnostics.filter(d => d.includes("conditional") || d.includes("differential"))).toEqual([]);
});
it("does not duplicate legacy rules covered by Calc extension ranges", async () => {
  const extension = '<calcext:conditional-formats><calcext:conditional-format calcext:target-range-address="Sheet1.B2:C3"><calcext:condition calcext:value="&gt;0" calcext:apply-style-name="Highlight"/></calcext:conditional-format></calcext:conditional-formats>';
  const { parts } = await convert(false, extension);
  expect(parts.get("xl/worksheets/sheet1.xml")!.split("<cfRule")).toHaveLength(2);
});
it("reports unsupported map rules instead of silently losing them", async () => {
  const { diagnostics } = await convert(false, "", "unknown(1)");
  expect(diagnostics.some(d => d.includes("conditional") && d.includes("unknown(1)"))).toBe(true);
});
it("keeps map targets outside partially overlapping extension ranges", async () => {
  const extension = '<calcext:conditional-formats><calcext:conditional-format calcext:target-range-address="Sheet1.B2"><calcext:condition calcext:value="&gt;0" calcext:apply-style-name="Highlight"/></calcext:conditional-format></calcext:conditional-formats>';
  const { parts } = await convert(false, extension);
  const sheet = parts.get("xl/worksheets/sheet1.xml")!;
  expect(sheet).toContain('conditionalFormatting sqref="B2"');
  expect(sheet).toContain('conditionalFormatting sqref="B3:C3"');
  expect(sheet).toContain('conditionalFormatting sqref="C2"');
  expect(sheet.split("<cfRule")).toHaveLength(4);
});
it("rebases relative comparison operands from the map base cell", async () => {
  const { parts, diagnostics } = await convert(false, "", "of:cell-content()&gt;[.A1]");
  expect(parts.get("xl/worksheets/sheet1.xml")).toContain('operator="greaterThan"><formula>B2</formula>');
  expect(diagnostics.filter(d => d.includes("conditional"))).toEqual([]);
});

it.each([
  ['explicit blanks', '<table:table-row table:number-rows-repeated="2"><table:table-cell table:style-name="Child" table:number-columns-repeated="2"/></table:table-row>', 'A1:B2'],
  ['row defaults', '<table:table-row table:default-cell-style-name="Child"><table:table-cell table:number-columns-repeated="2"/></table:table-row>', 'A1:B1'],
  ['column boundaries', '<table:table-column/><table:table-column table:default-cell-style-name="Child"/><table:table-row><table:table-cell table:number-columns-repeated="3"/></table:table-row>', 'B1']
])("preserves maps on %s without materializing cells", async (_name, cells, range) => {
  const { parts, diagnostics } = await convert(false, "", "cell-content()&gt;0", cells);
  expect(parts.get("xl/worksheets/sheet1.xml")).toContain('conditionalFormatting sqref="' + range + '"');
  expect(diagnostics.filter(d => d.includes("conditional"))).toEqual([]);
});

it.each([1000, 1048576])("keeps conditional-only A1:Y%s sparse under the cell limit", async rows => {
  const extension = `<calcext:conditional-formats><calcext:conditional-format calcext:target-range-address="Sheet1.A1:Y${rows}"><calcext:condition calcext:value="formula-is(TRUE())" calcext:apply-style-name="Highlight"/></calcext:conditional-format></calcext:conditional-formats>`;
  const cells = '<table:table-row><table:table-cell office:value-type="float" office:value="1"/></table:table-row><table:table-row/><table:table-row><table:table-cell table:number-columns-repeated="2"/><table:table-cell office:value-type="string"><text:p xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">End</text:p></table:table-cell></table:table-row>';
  const { parts, output } = await convert(false, extension, "cell-content()&gt;0", cells, 20);
  const sheet = parts.get("xl/worksheets/sheet1.xml")!;
  expect(sheet.split("<c ").length - 1).toBe(2);
  expect(sheet).toContain('r="A1"');
  expect(sheet).toContain('r="C3"');
  expect(sheet).toContain('<dimension ref="A1:C3"/>');
  expect(sheet).toContain(`conditionalFormatting sqref="A1:Y${rows}"`);
  expect(sheet).toContain('<formula>TRUE</formula>');
  expect(parts.get("xl/styles.xml")).toContain('rgb="FF00FF00"');
  const reopened = await readXlsx(output, context);
  const edited = { ...reopened, sheets: reopened.sheets.map(sheet => ({ ...sheet,
    cells: [...sheet.cells, { row: rows - 1, column: 24, value: { kind: "number" as const, value: 7 } }]
  })) };
  const saved = await createXlsxWriter("2008")(edited, [], { ...context, limits: { ...context.limits, cells: 20 } });
  const editedSheet = new TextDecoder().decode(readZipArchiveEntries(saved).get("xl/worksheets/sheet1.xml")!);
  expect(editedSheet.split("<c ").length - 1).toBe(3);
  expect(editedSheet).toContain(`r="Y${rows}"`);
  expect(editedSheet).toContain(`conditionalFormatting sqref="A1:Y${rows}"`);
  expect(editedSheet).toContain('<formula>TRUE</formula>');
});
