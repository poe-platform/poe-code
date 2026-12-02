import { expect, it } from "vitest";
import { createZipCodec } from "@poe-code/office-package";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { renderCellText } from "@poe-code/spreadsheet-engine/formatting";
import { readOdf } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const limits = { maxArchiveBytes: 100000, maxEntryBytes: 100000, maxTotalBytes: 100000,
  maxMembers: 10, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 100000, chunkSize: 4096 };

it.each([
  ["hu", "HU", "40E", "március"], ["en", "US", "409", "March"], ["", "", "", "March"]
])("preserves the %s/%s date style locale", async (language, country, lcid, month) => {
  const xml = `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
    xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0"
    xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0">
    <office:automatic-styles><number:date-style style:name="date" ${language ? `number:language="${language}" number:country="${country}"` : ""}>
      <number:year number:style="long"/><number:text>. </number:text><number:month number:style="long" number:textual="true"/>
      <number:text> </number:text><number:day/><number:text>.</number:text></number:date-style>
      <style:style style:name="cell" style:family="table-cell" style:data-style-name="date"/></office:automatic-styles>
    <office:body><office:spreadsheet><table:table table:name="Dates"><table:table-row>
      <table:table-cell table:style-name="cell" office:value-type="date" office:date-value="2024-03-05"/>
    </table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`;
  const zip = createZipCodec();
  const entry = await zip.makeZipEntry("content.xml", new TextEncoder().encode(xml),
    { modified: new Date("2000-01-01Z"), mode: 0o644, directory: false, symlink: false, compression: "deflate" }, limits, context.signal);
  const book = await readOdf(await zip.writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, context.signal), context);
  const cell = book.sheets[0]!.cells[0]!;
  expect(cell.value).toMatchObject({ kind: "number", value: 45356 });
  expect(cell.format).toBe((lcid ? `[$-${lcid}]` : "") + 'yyyy". "mmmm" "d"."');
  expect(await renderCellText(cell, book, context, "preserve")).toBe(`2024. ${month} 5.`);
});
