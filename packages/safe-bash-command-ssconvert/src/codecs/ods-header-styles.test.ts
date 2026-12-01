import {expect, it, vi} from "vitest";
import {parseXml} from "@poe-code/safe-fs/xml";
import {odfSheetMetadata} from "@poe-code/spreadsheet-format-ods/odf-metadata";
import {sheetPrintSettings} from "@poe-code/spreadsheet-engine/rendering/print/settings";
import {createXlsxWriter} from "@poe-code/spreadsheet-format-xlsx/xlsx";
import {createZipCodec} from "@poe-code/office-package";
import {suppliedDefaultFont} from "safe-bash-pdf-engine";
import {defaultSsconvertLimits} from "../engine.js";
import type {CapabilityContext} from "../contracts.js";
import type {Workbook} from "../workbook.js";
import {writePdf} from "./pdf.js";
import {pdfText} from "./pdf-text.test-support.js";

it.each([false, true])("preserves ODS header fonts, fields and multiline space (plain=%s)", async plain => {
  const root = parseXml(`<office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
    xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
    xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"
    xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0">
    <office:font-face-decls><style:font-face style:name="Arial1" svg:font-family="Arial"/></office:font-face-decls>
    <office:automatic-styles>
      <style:style style:name="ta" style:family="table" style:master-page-name="Default"/>
      <style:style style:name="MT1" style:family="text"><style:text-properties style:font-name="Arial1" fo:font-size="10pt" fo:font-weight="normal"/></style:style>
      <style:style style:name="MT2" style:family="text" style:parent-style-name="MT1"><style:text-properties fo:font-size="14pt" fo:font-weight="bold"/></style:style>
      <style:page-layout style:name="page"><style:page-layout-properties fo:margin="20pt"/>
        <style:header-style><style:header-footer-properties fo:min-height="0pt" fo:margin-bottom="7pt"/></style:header-style>
      </style:page-layout>
    </office:automatic-styles>
    <office:master-styles><style:master-page style:name="Default" style:page-layout-name="page">
      <style:header><style:region-left><text:p><text:span text:style-name="MT1">côté</text:span></text:p></style:region-left>
        <style:region-center><text:p><text:span text:style-name="${plain ? "MT1" : "MT2"}">Extraction été<text:line-break/>suite <text:sheet-name/></text:span></text:p></style:region-center>
        <style:region-right><text:p><text:span text:style-name="MT1"><text:page-number/> / <text:page-count/></text:span></text:p></style:region-right>
      </style:header>
      <style:footer><text:p><text:span text:style-name="MT2">footer</text:span></text:p></style:footer>
    </style:master-page></office:master-styles><table:table table:style-name="ta"/>
  </office:document>`);
  const resolve = vi.fn(async () => suppliedDefaultFont().bytes);
  const context: CapabilityContext = {signal: new AbortController().signal, own() {}, environment: {env: {}, locale: "C", timezone: "UTC"},
    limits: defaultSsconvertLimits, fonts: {resolve}};
  const book: Workbook = {sheets: [{id: "one", name: "Données", cells: [{row: 0, column: 0, value: {kind: "string", value: "body"}}],
    unsupportedRecords: await odfSheetMetadata(root.children.at(-1)!, () => {}, [root])}]};
  const before = structuredClone(book), size = plain ? 10 : 14;
  const settings = sheetPrintSettings(book.sheets[0]!, context);
  expect(settings.headerRuns.Middle?.[0]).toMatchObject({family: "Arial", bold: !plain, size});
  expect(settings.margins.top).toBe(20 + size * 2 + 7);
  const {runs} = await pdfText(await writePdf(book, [], context));
  expect(runs).toEqual(expect.arrayContaining([
    expect.objectContaining({text: "Extraction été", size}), expect.objectContaining({text: "suite Données", size}),
    expect.objectContaining({text: "côté", size: 10}), expect.objectContaining({text: "1 / 1", size: 10}),
    expect.objectContaining({text: "footer", size: 14})
  ]));
  expect(resolve).toHaveBeenCalledWith(expect.objectContaining({family: "Arial", bold: !plain}));
  const first = runs.find(run => run.text === "Extraction été")!, second = runs.find(run => run.text === "suite Données")!;
  expect(first.glyphs[0]!.y - second.glyphs[0]!.y).toBeGreaterThanOrEqual(size);
  expect(second.glyphs[0]!.y).toBeGreaterThan(runs.find(run => run.text === "body")!.glyphs[0]!.y + size);
  const zip = createZipCodec();
  const bytes = await createXlsxWriter("2008")(book, [], context);
  const limits = {maxArchiveBytes: 100000, maxEntryBytes: 100000, maxTotalBytes: 100000,
    maxMembers: 20, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 100000, chunkSize: 4096};
  const archive = await zip.readZipArchive(bytes, limits, context.signal);
  let sheet = "";
  for await (const chunk of zip.decodeZipEntry(archive.entries.find(entry => entry.name === "xl/worksheets/sheet1.xml")!, limits, context.signal))
    sheet += new TextDecoder().decode(chunk);
  sheet = parseXml(sheet).children.find(node => node.localName === "headerFooter")!.children.find(node => node.localName === "oddHeader")!.text;
  expect(sheet).toContain(plain ? '&C&"Arial,Regular"&10' : '&C&"Arial,Bold"&14');
  expect(sheet).toContain("&A");
  expect(sheet).toContain("&P / &N");
  expect(book).toEqual(before);
});
