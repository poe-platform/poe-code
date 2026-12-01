import { expect, it } from "vitest";
import { createZipCodec } from "@poe-code/office-package";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { sheetPrintSettings } from "@poe-code/spreadsheet-engine/rendering/print/settings";
import { readOdf } from "./odf.js";

it("imports inherited row breaks across repeated rows and groups, honoring auto overrides", async () => {
  const context: CapabilityContext = { signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
  const xml = `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
    xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"
    xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0">
    <office:automatic-styles>
      <style:style style:name="break" style:family="table-row"><style:table-row-properties fo:break-before="page"/></style:style>
      <style:style style:name="child" style:family="table-row" style:parent-style-name="break"/>
      <style:style style:name="auto" style:family="table-row" style:parent-style-name="break"><style:table-row-properties fo:break-before="auto"/></style:style>
    </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Sheet1">
      <table:table-row table:style-name="break"/>
      <table:table-row table:number-rows-repeated="44"/>
      <table:table-row-group><table:table-row table:style-name="child" table:number-rows-repeated="2"/></table:table-row-group>
      <table:table-row table:style-name="auto"/>
      <table:table-row/>
    </table:table></office:spreadsheet></office:body></office:document-content>`;
  const codec = createZipCodec(), limits = { maxArchiveBytes: 100000, maxEntryBytes: 100000, maxTotalBytes: 100000,
    maxMembers: 10, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 100000, chunkSize: 4096 };
  const entry = await codec.makeZipEntry("content.xml", new TextEncoder().encode(xml),
    { modified: new Date(0), mode: 0o644, directory: false, symlink: false, compression: "deflate" }, limits, context.signal);
  const bytes = await codec.writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, context.signal);
  const book = await readOdf(bytes, context);
  expect(sheetPrintSettings(book.sheets[0]!, context).rowBreaks).toEqual([
    { position: 45, type: "manual" }, { position: 46, type: "manual" }
  ]);
});
