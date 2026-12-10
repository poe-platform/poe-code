import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { runSofficeCli, runSofficeFileCli, createStoredZipArchive } from "./index.js";

// LibreOffice core sc/qa/unit/data/ods/conditionalformat_containstext.ods
// at 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0).
it("prints LibreOffice calcext text conditions with byte/file parity", async () => {
  const input = await readFile(new URL("./fixtures/conditionalformat_containstext.ods", import.meta.url));
  let reference: Uint8Array | undefined;
  for (const route of ["bytes", "file"]) {
    const files = new Map<string, Uint8Array>([["/input.ods", input]]), filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/input.ods", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.ods"];
    let stderr = "";
    const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
      filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(filesystem, "/input.pdf");
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const display = pdf.getPage(0).evaluateDisplayList();
    const fills = display.paths.filter(path => path.fillColor);
    assert.equal(fills.length, 2, "A1 and A2 receive the Good fill; A3 and A4 do not");
    for (const fill of fills) assert.deepEqual([fill.fillColor!.r, fill.fillColor!.g, fill.fillColor!.b].map(c => Math.round(c * 255)), [204, 255, 204]);
    const green = display.glyphs.filter(glyph => glyph.color.g > 0 && glyph.color.r === 0 && glyph.color.b === 0);
    assert.equal(green.map(glyph => glyph.unicode).join(""), "testtesting");
    for (const glyph of green) assert.equal(Math.round(glyph.color.g * 255), 102);
    for (const text of ["test", "testing", "a", "b"]) assert.ok(pdf.extractText().includes(text));
    if (reference) assert.deepEqual(output, reference);
    reference = output;
  }
});


it("limits text conditions to their range and honors their first matching style", async () => {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:calcext="urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0"';
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    mimetype: "application/vnd.oasis.opendocument.spreadsheet",
    "content.xml": `<office:document-content ${ns}><office:automatic-styles>
      <style:style style:name="sheet" style:family="table"/>
      <style:style style:name="green" style:family="table-cell"><style:table-cell-properties fo:background-color="#ccffcc"/></style:style>
      <style:style style:name="red" style:family="table-cell"><style:table-cell-properties fo:background-color="#ff0000"/></style:style>
      </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Quoted Sheet" table:style-name="sheet">
      <table:table-row>${["TEST", "test"].map(value => `<table:table-cell office:value-type="string"><text:p>${value}</text:p></table:table-cell>`).join("")}</table:table-row>
      <calcext:conditional-formats><calcext:conditional-format calcext:target-range-address="'Quoted Sheet'.A1:'Quoted Sheet'.A1">
      <calcext:condition calcext:value="contains-text(&quot;test&quot;)" calcext:apply-style-name="green"/>
      <calcext:condition calcext:value="contains-text(&quot;test&quot;)" calcext:apply-style-name="red"/>
      </calcext:conditional-format></calcext:conditional-formats></table:table></office:spreadsheet></office:body></office:document-content>`
  }).map(([name, content]) => [name, new TextEncoder().encode(content)])));
  const files = new Map([["/input.ods", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.ods"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const fills = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor);
  assert.equal(fills.length, 1, "only A1 matches, case-insensitively; B1 is outside the range");
  assert.equal(fills[0]!.fillColor!.g, 1, "the earlier green rule wins over red");
});
