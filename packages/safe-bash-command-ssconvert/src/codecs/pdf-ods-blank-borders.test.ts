import {expect, it, vi} from "vitest";
import {PDFPage} from "pdf-lib";
import {createZipCodec} from "@poe-code/office-package";
import {readOdf} from "@poe-code/spreadsheet-format-ods/odf";
import {suppliedDefaultFont} from "safe-bash-pdf-engine";
import {defaultSsconvertLimits} from "../engine.js";
import type {CapabilityContext} from "../contracts.js";
import {writePdf} from "./pdf.js";
import {pdfText} from "./pdf-text.test-support.js";

const context: CapabilityContext = {signal: new AbortController().signal, own() {},
  environment: {env: {}, locale: "C", timezone: "UTC"}, limits: {...defaultSsconvertLimits, cells: 100, workbookNodes: 10000},
  fonts: {async resolve() {return suppliedDefaultFont().bytes;}}};

async function fixture(repeated: boolean, zero: boolean) {
  const xml = `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0">
    <office:automatic-styles>
      <style:style style:name="left" style:family="table-cell"><style:table-cell-properties fo:border-left="1.76pt solid #000000"/></style:style>
      <style:style style:name="right" style:family="table-cell"><style:table-cell-properties fo:border-right="1.76pt solid #000000"/></style:style>
    </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Data">
      <table:table-row><table:table-cell office:value-type="float" office:value="1"/></table:table-row>
      <table:table-row${repeated ? ' table:number-rows-repeated="2"' : ''}>
        <table:table-cell table:style-name="left" ${zero ? 'office:value-type="float" office:value="0"' : ''}/>
        <table:table-cell table:style-name="right" ${zero ? 'office:value-type="float" office:value="0"' : ''}/>
        <table:table-cell office:value-type="float" office:value="2"/>
      </table:table-row>
      <table:table-row><table:table-cell table:number-columns-repeated="2"/><table:table-cell office:value-type="float" office:value="3"/></table:table-row>
      <table:table-row table:number-rows-repeated="1048572"><table:table-cell table:style-name="left" table:number-columns-repeated="1024"/></table:table-row>
    </table:table></office:spreadsheet></office:body></office:document-content>`;
  const zip = createZipCodec(), limits = {maxArchiveBytes: 100000, maxEntryBytes: 100000, maxTotalBytes: 100000,
    maxMembers: 10, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 100000, chunkSize: 4096};
  const entry = await zip.makeZipEntry("content.xml", new TextEncoder().encode(xml),
    {modified: new Date(0), mode: 0o644, directory: false, symlink: false, compression: "deflate"}, limits, context.signal);
  return readOdf(await zip.writeZipArchive({entries: [entry], comment: new Uint8Array()}, limits, context.signal), context);
}

it.each([false, true])("prints blank ODS borders identically to numeric controls without expanding the tail (repeated=%s)", async repeated => {
  const blank = await fixture(repeated, false), control = await fixture(repeated, true);
  expect(blank.sheets[0]!.cells).toHaveLength(repeated ? 4 : 3);
  const lines = vi.spyOn(PDFPage.prototype, "drawLine");
  try {
    await writePdf(control, [], context);
    const expected = [...lines.mock.calls];
    expect(expected).toHaveLength(repeated ? 4 : 2);
    lines.mockClear();
    const result = await pdfText(await writePdf(blank, [], context));
    expect(lines.mock.calls).toEqual(expected);
    expect(result.pdf.getPageCount()).toBe(1);
    expect(result.runs.map(run => run.text)).not.toContain("0");
  } finally {lines.mockRestore();}
});
