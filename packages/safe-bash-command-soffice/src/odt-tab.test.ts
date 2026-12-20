import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeFileCli } from "./index.js";

const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
async function convert(body: string | Uint8Array, styles = "") {
  const input = typeof body === "string" ? createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content ${ns}><office:automatic-styles>${styles}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`)}) : body;
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  let stderr = "";
  const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.odt"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) { stderr += typeof bytes === "string" ? bytes : new TextDecoder().decode(bytes); }}});
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
}
it("positions the supplied default tab on the LibreOffice WASM stop", async () => {
  const glyphs = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-tab.odt", import.meta.url))));
  assert.equal(glyphs.map(g => g.unicode).join(""), "AlphaBeta");
  assert.ok(Math.abs(glyphs[5]!.matrix[4] - glyphs[0]!.matrix[4] - 56.7) < 0.1);
  assert.equal(glyphs[5]!.baselineY, glyphs[0]!.baselineY);
});
it("advances consecutive and leading tabs while preserving adjacent span styles", async () => {
  const glyphs = await convert('<text:p><text:tab/>A<text:tab/><text:tab/><text:span text:style-name="Bold">B</text:span>C</text:p>', '<style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>');
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABC");
  assert.ok(Math.abs(glyphs[0]!.matrix[4] - 54.1 - 144 / 2.54) < 0.01);
  assert.ok(Math.abs(glyphs[1]!.matrix[4] - glyphs[0]!.matrix[4] - 288 / 2.54) < 0.01);
  assert.deepEqual(glyphs.map(g => g.fontName), ["Helvetica", "Helvetica-Bold", "Helvetica"]);
});
it("inherits authored stops and continues on the configured default grid", async () => {
  const glyphs = await convert('<text:p text:style-name="Child">A<text:tab/>B<text:tab/>C</text:p>', '<style:default-style style:family="paragraph"><style:paragraph-properties style:tab-stop-distance="1in"/></style:default-style><style:style style:name="Parent" style:family="paragraph"><style:paragraph-properties><style:tab-stops><style:tab-stop style:position="90pt"/></style:tab-stops></style:paragraph-properties></style:style><style:style style:name="Child" style:family="paragraph" style:parent-style-name="Parent"/>');
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABC");
  assert.ok(Math.abs(glyphs[1]!.matrix[4] - glyphs[0]!.matrix[4] - 90) < 0.01);
  assert.ok(Math.abs(glyphs[2]!.matrix[4] - glyphs[0]!.matrix[4] - 144) < 0.01);
});
