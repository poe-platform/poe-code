import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { parseXml } from "@poe-code/safe-fs/xml";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

for (const populated of [false, true]) for (const route of ["bytes", "file"]) {
  it(`keeps dynamic ODS print fields through XLSX (${route}, populated=${populated})`, async () => {
    const source = await readFile(new URL("../../safe-bash-command-ssconvert/src/fixtures/ods/conditionalformat_rangelist.ods", import.meta.url));
    const entries = readZipArchiveEntries(source);
    if (populated) entries.set("content.xml", new TextEncoder().encode(new TextDecoder().decode(entries.get("content.xml")!)
      .replaceAll('table:style-name="ce1"/>', 'table:style-name="ce1" office:value-type="float" office:value="1"><text:p>1</text:p></table:table-cell>')));
    const input = createStoredZipArchive(Object.fromEntries(entries));
    const files = new Map([["/input.ods", input]]), filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/input.ods", input);
    const args = ["--headless", "--convert-to", "xlsx", "/input.ods"];
    const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
      filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
    if (route === "file") files.set("/input.xlsx", await readFuseFile(filesystem, "/input.xlsx"));
    const xml = new TextDecoder().decode(readZipArchiveEntries(files.get("/input.xlsx")!).get("xl/worksheets/sheet1.xml")!);
    assert.ok(xml.includes("<oddHeader>&amp;C&amp;A</oddHeader>"), xml);
    assert.ok(xml.includes("<oddFooter>&amp;CPage &amp;P</oddFooter>"), xml);
    assert.ok(!xml.includes("<evenHeader>"));
    assert.ok(!xml.includes("<evenFooter>"));
    const rendered = await runSofficeCli(["--convert-to", "pdf", "/input.xlsx"], files);
    assert.equal(rendered.exitCode, 0, rendered.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const headerY = Math.max(...glyphs.map(glyph => glyph.baselineY));
    assert.equal(glyphs.filter(glyph => glyph.baselineY === headerY).map(glyph => glyph.unicode).join(""), "Sheet1");
    assert.equal(glyphs.filter(glyph => glyph.baselineY < 100).map(glyph => glyph.unicode).join(""), "Page 1");
  });
}

for (const route of ["bytes", "file"]) {
  it(`translates ODS page and decoration margins to XLSX (${route})`, async () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
    const input = createStoredZipArchive({
      mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
      "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="table" style:family="table" style:master-page-name="Default"/></office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Sheet1" table:style-name="table"><table:table-row><table:table-cell office:value-type="string"><text:p>test</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`),
      "styles.xml": encode(`<office:document-styles ${namespaces}><office:automatic-styles><style:page-layout style:name="page"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin-left="1cm" fo:margin-right="3cm" fo:margin-top="2cm" fo:margin-bottom="2.5cm"/><style:header-style><style:header-footer-properties fo:min-height="0.75cm" fo:margin-bottom="0.25cm"/></style:header-style><style:footer-style><style:header-footer-properties fo:min-height="0.75cm" fo:margin-top="0.25cm"/></style:footer-style></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="page"><style:header><text:p><text:sheet-name/></text:p></style:header><style:footer><text:p>Page <text:page-number/></text:p></style:footer></style:master-page></office:master-styles></office:document-styles>`)
    });
    const files = new Map([["/input.ods", input]]), filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/input.ods", input);
    const args = ["--headless", "--convert-to", "xlsx", "/input.ods"];
    const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
      filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
    const bytes = route === "bytes" ? files.get("/input.xlsx")! : await readFuseFile(filesystem, "/input.xlsx");
    const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")!));
    const margins = xml.children.find(node => node.localName === "pageMargins")!;
    for (const [side, cm] of Object.entries({ left: 1, right: 3, top: 2.75, bottom: 3.25, header: 2, footer: 2.5 })) {
      const inches = Number(margins.attributes.find(attribute => attribute.localName === side)?.value);
      assert.ok(Math.abs(inches - cm / 2.54) < 0.000001, `${side}: ${inches}`);
    }
    const decorations = xml.children.find(node => node.localName === "headerFooter")!;
    assert.equal(decorations.children.find(node => node.localName === "oddHeader")?.text, "&C&A");
    assert.equal(decorations.children.find(node => node.localName === "oddFooter")?.text, "&CPage &P");
  });
}
