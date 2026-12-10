import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

for (const optimal of [undefined, "false", "0", "true", "1"]) for (const wrap of [undefined, "no-wrap"]) it(`preserves ODS hard line breaks through XLSX (wrap=${wrap}, optimal=${optimal})`, async () => {
  const input = createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"
    xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0">
    <office:automatic-styles>
      <style:style style:name="row" style:family="table-row"><style:table-row-properties style:row-height="10mm" ${optimal === undefined ? "" : `style:use-optimal-row-height="${optimal}"`}/></style:style>
      <style:style style:name="cell" style:family="table-cell"><style:text-properties fo:font-weight="bold"/><style:table-cell-properties fo:background-color="#ffcc00" ${wrap ? `fo:wrap-option="${wrap}"` : ""}/></style:style>
    </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Sheet1">
      ${["<text:p>first<text:line-break/>second</text:p>", "<text:p>first</text:p><text:p>second</text:p>"].map(text => `<table:table-row table:style-name="row">
        <table:table-cell table:style-name="cell" office:value-type="string"><text:p>neighbor</text:p></table:table-cell>
        <table:table-cell table:style-name="cell" office:value-type="string">${text}</table:table-cell>
        <table:table-cell office:value-type="string">${text}</table:table-cell>
      </table:table-row>`).join("")}
    </table:table></office:spreadsheet></office:body></office:document-content>`) });
  const original = input.slice(), files = new Map([["/input.ods", input]]), filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/input.ods", input);
  const args = ["--convert-to", "xlsx", "/input.ods"];
  const buffered = await runSofficeCli(args, files);
  assert.equal(buffered.exitCode, 0, buffered.stderr);
  assert.equal(buffered.stderr, "");
  let stderr = "";
  const command = await runSofficeFileCli(args, { filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  assert.equal(command.exitCode, 0, stderr);
  assert.equal(stderr, "");
  const output = files.get("/input.xlsx")!;
  assert.deepEqual(readZipArchiveEntries(await readFuseFile(filesystem, "/input.xlsx")), readZipArchiveEntries(output));
  assert.deepEqual(input, original);
  assert.deepEqual(await readFuseFile(filesystem, "/input.ods"), original);
  const entries = readZipArchiveEntries(output);
  const xml = (name: string) => parseXml(new TextDecoder().decode(entries.get(name)!));
  const strings = xml("xl/sharedStrings.xml").children.map(item => item.children.find(n => n.localName === "t")!.text);
  const xfs = xml("xl/styles.xml").children.find(n => n.localName === "cellXfs")!.children;
  const rows = xml("xl/worksheets/sheet1.xml").children.find(n => n.localName === "sheetData")!.children;
  for (const row of rows) {
    assert.deepEqual(row.children.map(cell => strings[Number(cell.children.find(n => n.localName === "v")!.text)]), ["neighbor", "first\nsecond", "first\nsecond"]);
    assert.equal(row.attributes.find(a => a.localName === "customHeight")?.value, optimal === "true" || optimal === "1" ? undefined : "1");
    assert.ok(Math.abs(Number(row.attributes.find(a => a.localName === "ht")?.value) - 72 / 2.54) < 0.001);
    const styles = row.children.map(cell => xfs[Number(cell.attributes.find(a => a.localName === "s")?.value ?? 0)]!);
    assert.deepEqual(styles.map(style => style.children.find(n => n.localName === "alignment")!.attributes.find(a => a.localName === "wrapText")?.value), ["0", "1", "1"]);
    assert.deepEqual(styles[0]!.attributes, styles[1]!.attributes, "font, fill, borders and number format stay intact");
  }
  const pdfArgs = ["--convert-to", "pdf", "/input.xlsx"];
  const rendered = await runSofficeCli(pdfArgs, files);
  assert.equal(rendered.exitCode, 0, rendered.stderr);
  assert.equal((await runSofficeFileCli(pdfArgs, { filesystem:filesystem, stdout: { async write() {} }, stderr: { async write() {} } })).exitCode, 0);
  assert.deepEqual(await readFuseFile(filesystem, "/input.pdf"), files.get("/input.pdf"));
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  const firsts = glyphs.filter(g => g.unicode === "f"), seconds = glyphs.filter(g => g.unicode === "s");
  assert.equal(firsts.length, 4);
  assert.equal(seconds.length, 8); // Each first and second contains an s.
  assert.equal(new Set(glyphs.map(g => g.baselineY)).size, 4, "both rows retain two visible lines");
});
