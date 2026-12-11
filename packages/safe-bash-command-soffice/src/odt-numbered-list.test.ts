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
const styles = '<text:list-style style:name="L"><text:list-level-style-number text:level="1" style:num-format="1" style:num-suffix="." text:start-value="3"><style:list-level-properties text:space-before="0pt" text:min-label-width="18pt"/></text:list-level-style-number><text:list-level-style-number text:level="2" style:num-format="1" style:num-suffix=")"><style:list-level-properties text:space-before="18pt" text:min-label-width="18pt"/></text:list-level-style-number></text:list-style>';
it("retains the fixture labels and indentation without modifying the source", async () => {
  const glyphs = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-numbered-list.odt", import.meta.url))));
  assert.equal(glyphs.map(g => g.unicode).join(""), "1.Alpha item2.Beta item");
  assert.ok(Math.abs(glyphs[0]!.matrix[4] - 54) < 0.2);
  assert.ok(Math.abs(glyphs[2]!.matrix[4] - 72) < 0.2);
});
it("keeps starts, item restarts, nested levels, extra paragraphs and plain text distinct", async () => {
  const glyphs = await convert('<text:p>Plain</text:p><text:list text:style-name="L"><text:list-item><text:p>A</text:p><text:p>Extra</text:p><text:list><text:list-item><text:p>B</text:p></text:list-item><text:list-item><text:p>C</text:p></text:list-item></text:list></text:list-item><text:list-item text:start-value="8"><text:p>D</text:p></text:list-item><text:list-item><text:p>E</text:p></text:list-item></text:list><text:list text:style-name="L"><text:list-item><text:p>F</text:p></text:list-item></text:list><text:p>End</text:p>', styles);
  assert.equal(glyphs.map(g => g.unicode).join(""), "Plain3.AExtra1)B2)C8.D9.E3.FEnd");
  assert.ok(Math.abs(glyphs.find(g => g.unicode === "B")!.matrix[4] - 90) < 0.1);
});
it("keeps inline styles after the generated label", async () => {
  const glyphs = await convert('<text:list text:style-name="L"><text:list-item><text:p><text:span text:style-name="Bold">A</text:span>B</text:p></text:list-item></text:list>', styles + '<style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>');
  assert.equal(glyphs.map(g => g.unicode).join(""), "3.AB");
  assert.deepEqual(glyphs.slice(-2).map(g => g.fontName), ["Helvetica-Bold", "Helvetica"]);
});
it("reads styles.xml rules and label alignment while wrapping at the item indent", async () => {
  const input = createStoredZipArchive({
    "styles.xml": new TextEncoder().encode(`<office:document-styles ${ns}><office:styles><text:list-style style:name="L"><text:list-level-style-number text:level="1" style:num-format="1" style:num-suffix="."><style:list-level-properties text:list-level-position-and-space-mode="label-alignment"><style:list-level-label-alignment fo:margin-left="36pt" fo:text-indent="-18pt" text:label-followed-by="listtab" text:list-tab-stop-position="36pt"/></style:list-level-properties></text:list-level-style-number></text:list-style></office:styles></office:document-styles>`),
    "content.xml": new TextEncoder().encode(`<office:document-content ${ns}><office:body><office:text><text:list text:style-name="L"><text:list-header><text:p>Header</text:p></text:list-header><text:list-item><text:p>${"Word ".repeat(50)}End</text:p></text:list-item></text:list></office:text></office:body></office:document-content>`)
  });
  const glyphs = await convert(input);
  assert.equal(glyphs.slice(0, 8).map(g => g.unicode).join(""), "Header1.");
  assert.equal(glyphs.filter(g => g.unicode === "1").length, 1);
  assert.ok(Math.abs(glyphs[6]!.matrix[4] - 72) < 0.1);
  assert.ok(Math.abs(glyphs[8]!.matrix[4] - 90) < 0.1);
  const wrapped = glyphs.find(g => g.baselineY !== glyphs[8]!.baselineY && g.unicode === "W")!;
  assert.ok(wrapped);
  assert.ok(Math.abs(wrapped.matrix[4] - 90) < 0.1);
});
