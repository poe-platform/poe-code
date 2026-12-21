import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, measureStandard14TextWidth } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, weight: string) => `<style:style style:name="${name}" style:family="${family}"><style:text-properties fo:font-weight="${weight}"/></style:style>`;
async function convert(body: string | Uint8Array, defaults = "") {
  const input = typeof body !== "string" ? body : createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${style("Bold", "paragraph", "bold")}${style("Normal", "text", "normal")}${style("Strong", "text", "bold")}<style:style style:name="Child" style:family="paragraph" style:parent-style-name="Parent"/></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${style("Parent", "paragraph", "bold")}${defaults}</office:styles></office:document-styles>`)
  });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.odt"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
}
it("resolves paragraph bold, named parents, nested overrides and adjacent unchanged runs", async () => {
  const glyphs = await convert('<text:p text:style-name="Bold">A<text:span>B</text:span><text:span text:style-name="Normal">C<text:span text:style-name="Strong">D</text:span>E</text:span>F</text:p><text:p text:style-name="Child">G</text:p><text:p>H<text:span text:style-name="Strong">I</text:span>J</text:p>');
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFGHIJ");
  assert.deepEqual(glyphs.map(g => g.fontName), [true, true, false, true, false, true, true, false, true, false].map(bold => bold ? "Helvetica-Bold" : "Helvetica"));
  assert.ok(glyphs.every(g => g.fontSize === 11));
});
it("uses the actual bold face's advances and wrapping metrics", async () => {
  const glyphs = await convert(`<text:p text:style-name="Bold">${"mm ".repeat(50)}end</text:p>`);
  const first = glyphs.filter(g => g.baselineY === glyphs[0]!.baselineY);
  const width = measureStandard14TextWidth("mm ", "Helvetica-Bold", 11);
  assert.ok(Math.abs(first[3]!.matrix[4] - first[0]!.matrix[4] - width) < 0.002);
  assert.equal(first.map(g => g.unicode).join(""), Array<string>(Math.floor((504 + measureStandard14TextWidth(" ", "Helvetica-Bold", 11)) / width)).fill("mm").join(" ") + " ");
  assert.ok(glyphs.every(g => g.fontName === "Helvetica-Bold"));
});
it("inherits default paragraph weight and explicitly resets it in spans", async () => {
  const glyphs = await convert('<text:p>A<text:span text:style-name="Normal">B</text:span>C</text:p>', '<style:default-style style:family="paragraph"><style:text-properties fo:font-weight="bold"/></style:default-style>');
  assert.deepEqual(glyphs.map(g => g.fontName), ["Helvetica-Bold", "Helvetica", "Helvetica-Bold"]);
});

it("preserves authored bold in the supplied ODT reproduction", async () => {
  const glyphs = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-bold.odt", import.meta.url))));
  assert.equal(glyphs.map(g => g.unicode).join(""), "ODT styled");
  assert.ok(glyphs.every(g => g.fontName === "LiberationSans-Bold" && g.fontSize === 11));
});

it("retains table cell paragraph and inline bold without leaking across cells or paragraphs", async () => {
  const glyphs = await convert('<table:table><table:table-row><table:table-cell><text:p text:style-name="Bold">A<text:span text:style-name="Normal">B<text:span text:style-name="Strong">C</text:span>D</text:span>E</text:p><text:p>F</text:p></table:table-cell><table:table-cell/><table:table-cell><text:p>G<text:span text:style-name="Strong">H</text:span>I</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell><text:p text:style-name="Child">J</text:p></table:table-cell><table:table-cell><text:p>K</text:p></table:table-cell></table:table-row></table:table>');
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFGHIJK");
  assert.deepEqual(glyphs.map(g => g.fontName), [true, false, true, false, true, false, false, true, false, true, false].map(bold => bold ? "Helvetica-Bold" : "Helvetica"));
  assert.ok(glyphs[6]!.matrix[4] > glyphs[5]!.matrix[4] + 100);
  assert.equal(glyphs[9]!.matrix[4], glyphs[0]!.matrix[4]);
  assert.notEqual(glyphs[9]!.baselineY, glyphs[0]!.baselineY);
});

it("preserves bold and regular cells in the supplied ODT table reproduction", async () => {
  const glyphs = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-table-bold.odt", import.meta.url))));
  assert.equal(glyphs.map(g => g.unicode).join(""), "BOLD cellPLAIN cell");
  assert.deepEqual(glyphs.map(g => g.fontName), [...Array<string>(9).fill("LiberationSans-Bold"), ...Array<string>(10).fill("LiberationSans")]);
});
