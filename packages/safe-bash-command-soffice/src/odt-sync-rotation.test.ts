import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";
import { odtPdfBlocks } from "./odt-blocks.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
const style = (name: string, family: string, angle = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties${angle ? ` style:text-rotation-angle="${angle}" style:text-rotation-scale="line-height"` : ""}/></style:style>`;
function document(body: string, styles: string, automatic = "") {
  return {
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
  };
}
function convert(entries: Record<string, Uint8Array>) {
  const input = createStoredZipArchive(entries), original = input.slice();
  const files = new Map([["/input.odt", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  assert.deepEqual([...files.keys()], ["/input.odt", "/output/input.pdf"]);
  const pdf = PdfDocument.load(files.get("/output/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList().glyphs;
}

it("preserves synchronous ODT rotation in direct, named, span and reset styles", () => {
  const named = style("Parent", "paragraph", "90");
  const automatic = style("Direct", "paragraph", "90") + style("Child", "paragraph", "", "Parent") +
    style("Span", "text", "90") + style("Off", "text", "0") + style("OffP", "paragraph", "0", "Parent");
  const body = '<text:p>A</text:p><text:p text:style-name="Direct">BC</text:p><text:p text:style-name="Child">DE</text:p><text:p>F<text:span text:style-name="Span">GH</text:span>I</text:p><text:p text:style-name="Direct">J<text:span text:style-name="Off">K</text:span>L</text:p><text:p text:style-name="OffP">M</text:p>';
  const glyphs = convert(document(body, named, automatic));
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFGHIJKLM");
  for (const glyph of glyphs) assert.deepEqual(glyph.matrix.slice(0, 4), "BCDEGHJL".includes(glyph.unicode) ? [0, 1, -1, 0] : [1, 0, 0, 1], glyph.unicode);
  for (const [first, second] of [[1, 2], [3, 4], [6, 7]]) {
    assert.equal(glyphs[first!]!.matrix[4], glyphs[second!]!.matrix[4]);
    assert.ok(glyphs[first!]!.matrix[5] < glyphs[second!]!.matrix[5]);
  }
});

it("resolves synchronous rotation defaults, nested inheritance and neighboring horizontal text", () => {
  const styles = '<style:default-style style:family="paragraph"><style:text-properties style:text-rotation-angle="90"/></style:default-style>' +
    style("On", "paragraph", "90") + style("Child", "paragraph", "", "On") +
    style("Off", "paragraph", "0", "On") + style("OffChild", "paragraph", "", "Off") +
    style("On", "text", "90") + style("Child", "text", "", "On") +
    style("Off", "text", "0", "On") + style("OffChild", "text", "", "Off");
  const body = '<text:p text:style-name="Child">A<text:span text:style-name="OffChild">B<text:span text:style-name="Child">C<text:span>D</text:span></text:span>E</text:span>F<text:span text:style-name="Off"/>G</text:p><text:p>H</text:p><text:p text:style-name="OffChild">I<text:span text:style-name="On">J</text:span>K</text:p><text:p text:style-name="Off">LM</text:p>';
  const glyphs = convert(document(body, styles));
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFGHIJKLM");
  for (const glyph of glyphs) assert.deepEqual(glyph.matrix.slice(0, 4), "ACDFGHJ".includes(glyph.unicode) ? [0, 1, -1, 0] : [1, 0, 0, 1], glyph.unicode);
  assert.equal(glyphs[11]!.baselineY, glyphs[12]!.baselineY);
  assert.ok(glyphs[11]!.matrix[4] < glyphs[12]!.matrix[4]);
});

it("distinguishes absent rotation from zero and ignores unsupported inherited overrides", () => {
  const entries = document('<text:p>A</text:p><text:p text:style-name="Child">B<text:span text:style-name="Off">C</text:span>D</text:p>',
    style("Parent", "paragraph", "90") + style("Child", "paragraph", "invalid", "Parent") + style("Off", "text", "0"));
  const blocks = odtPdfBlocks(entries["content.xml"], new Map(Object.entries(entries)));
  assert.deepEqual(blocks.map(block => block.text), ["A", "BCD"]);
  assert.deepEqual(blocks[0]!.styles, []);
  assert.deepEqual(blocks[1]!.styles!.map(({start, end, rotation}) => ({start, end, rotation})), [
    {start: 0, end: 1, rotation: true}, {start: 1, end: 2, rotation: false}, {start: 2, end: 3, rotation: true}
  ]);
});
