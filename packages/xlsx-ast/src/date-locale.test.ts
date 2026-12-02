import { expect, it } from "vitest";
import { createZipCodec } from "@poe-code/office-package";
import { parseXml } from "@poe-code/safe-fs/xml";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { readOdf } from "@poe-code/spreadsheet-format-ods/odf";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const limits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000,
  maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };
const zip = createZipCodec();

for (const edition of ["2006", "2008"] as const) it.each([
  [false, "", 'yyyy"."mm"."dd'],
  [true, "", 'yyyy"."mmmm"."dd'],
  [false, " mmm ddd", 'yyyy"."mm"."dd" mmm ddd"']
])(`exports French ODS dates with an Excel LCID (${edition}, %s, %s)`, async (textual, literal, pattern) => {
  const xml = `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
    xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0"
    xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0">
    <office:automatic-styles><number:date-style style:name="date" number:language="fr" number:country="FR">
      <number:year number:style="long"/><number:text>.</number:text><number:month number:style="long" number:textual="${textual}"/>
      <number:text>.</number:text><number:day number:style="long"/>${literal ? `<number:text>${literal}</number:text>` : ""}</number:date-style>
      <style:style style:name="cell" style:family="table-cell" style:data-style-name="date"/></office:automatic-styles>
    <office:body><office:spreadsheet><table:table table:name="Dates"><table:table-row>
      <table:table-cell table:style-name="cell" office:value-type="date" office:date-value="2024-03-05"/>
    </table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`;
  const entry = await zip.makeZipEntry("content.xml", new TextEncoder().encode(xml),
    { modified: new Date("2000-01-01Z"), mode: 0o644, directory: false, symlink: false, compression: "deflate" }, limits, context.signal);
  const book = await readOdf(await zip.writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, context.signal), context);
  const bytes = await createXlsxWriter(edition)(book, [], context);
  const archive = await zip.readZipArchive(bytes, limits, context.signal);
  let styles = "";
  for await (const chunk of zip.decodeZipEntry(archive.entries.find(e => e.name === "xl/styles.xml")!, limits, context.signal)) styles += new TextDecoder().decode(chunk);
  const formats = parseXml(styles).children.find(n => n.localName === "numFmts")!.children;
  expect(formats.map(n => n.attributes.find(a => a.localName === "formatCode")!.value)).toContain('[$-40C]' + pattern);
  const reopened = await readXlsx(bytes, context);
  expect(reopened.sheets[0]!.cells[0]).toMatchObject({ format: '[$-40C]' + pattern, value: { kind: "number", value: 45356 } });
});

it.each([
  ['[$-hu-HU]mmmm', '[$-40E]mmmm'],
  ['[$-040e]mmmm', '[$-040e]mmmm'],
  ['[Red][>0][$-fr-FR]mmmm;[$-en-US]mmmm', '[Red][>0][$-40C]mmmm;[$-409]mmmm'],
  ['[$-fr-FR]yyyy" [$-fr-FR] mmm ddd"', '[$-40C]yyyy" [$-fr-FR] mmm ddd"'],
  ['\\[$-fr-FR]0', '\\[$-fr-FR]0'],
  ['_[$-fr-FR]0', '_[$-fr-FR]0'],
  ['*[$-fr-FR]0', '*[$-fr-FR]0']
])("preserves format syntax while exporting locale tags: %s", async (format, expected) => {
  const bytes = await createXlsxWriter("2006")({ sheets: [{ id: "s", name: "Dates", cells: [
    { row: 0, column: 0, format, value: { kind: "number", value: 45356 } }
  ] }] }, [], context);
  expect((await readXlsx(bytes, context)).sheets[0]!.cells[0]!.format).toBe(expected);
});

it("refuses an unmapped locale instead of silently losing it in XLSX", async () => {
  await expect(createXlsxWriter("2006")({ sheets: [{ id: "s", name: "Dates", cells: [
    { row: 0, column: 0, format: '[$-zz-ZZ]yyyy.mm.dd', value: { kind: "number", value: 45356 } }
  ] }] }, [], context)).rejects.toMatchObject({ code: "unsupported-feature" });
});
