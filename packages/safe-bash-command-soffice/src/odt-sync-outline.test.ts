import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";
import { odtPdfBlocks } from "./odt-blocks.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
function document(body: string, styles: string, automatic = "") {
  return {
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
  };
}
function convert(entries: Record<string, Uint8Array>) {
  const input = createStoredZipArchive(entries), original = input.slice();
  const files = new Map([["/input.odt", input], ["/output/input.pdf", encode("previous PDF")]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  assert.deepEqual([...files.keys()], ["/input.odt", "/output/input.pdf"]);
  const pdf = PdfDocument.load(files.get("/output/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList().glyphs;
}
function paint(glyph: PdfPlacedGlyph, outlined: boolean) {
  assert.equal(glyph.renderMode ?? 0, outlined ? 2 : 0, `paint mode for ${glyph.unicode}`);
  assert.deepEqual(glyph.color, outlined ? {r: 1, g: 1, b: 1} : {r: 0, g: 0, b: 0});
  if (outlined) {
    assert.ok(glyph.outline?.segments.length);
    assert.deepEqual(glyph.outline.fillColor, {r: 1, g: 1, b: 1});
    assert.deepEqual(glyph.outline.strokeColor, {r: 0, g: 0, b: 0});
    assert.equal(glyph.outline.strokeWidth, 0.25);
  }
}

it("preserves synchronous ODT outlines from automatic, named and span styles", () => {
  const named = style("Parent", "paragraph", 'style:text-outline="true"');
  const automatic = style("Direct", "paragraph", 'style:text-outline="true"') + style("Child", "paragraph", "", "Parent") +
    style("Span", "text", 'style:text-outline="true"') + style("Off", "text", 'style:text-outline="false"') +
    style("OffP", "paragraph", 'style:text-outline="false"', "Parent");
  const body = '<text:p>A</text:p><text:p text:style-name="Direct">B</text:p><text:p text:style-name="Child">C</text:p><text:p>D<text:span text:style-name="Span">E</text:span>F</text:p><text:p text:style-name="Direct">G<text:span text:style-name="Off">H</text:span>I</text:p><text:p text:style-name="OffP">J</text:p>';
  const glyphs = convert(document(body, named, automatic));
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFGHIJ");
  for (const glyph of glyphs) paint(glyph, "BCEGI".includes(glyph.unicode));
});

it("resolves synchronous outline defaults, nested resets and adjacent text without changing geometry", () => {
  const styles = (enabled: boolean) => `<style:default-style style:family="paragraph"><style:text-properties style:text-outline="${enabled}"/></style:default-style>` +
    style("Parent", "paragraph", `style:text-outline="${enabled}"`) + style("Child", "paragraph", "", "Parent") +
    style("OffP", "paragraph", 'style:text-outline="false"', "Parent") + style("OffChild", "paragraph", "", "OffP") +
    style("On", "text", `style:text-outline="${enabled}"`) + style("OnChild", "text", "", "On") +
    style("Off", "text", 'style:text-outline="false"', "On") + style("OffChild", "text", "", "Off");
  const body = '<text:p text:style-name="Child">A<text:span text:style-name="OffChild">B<text:span text:style-name="OnChild">C<text:span>D</text:span></text:span>E</text:span>F<text:span text:style-name="Off"/>G</text:p><text:p>H</text:p><text:p text:style-name="OffChild">I<text:span text:style-name="On">J</text:span>K</text:p>';
  const actual = convert(document(body, styles(true))), plain = convert(document(body, styles(false)));
  assert.equal(actual.map(g => g.unicode).join(""), "ABCDEFGHIJK");
  const geometry = (g: PdfPlacedGlyph) => ({text: g.unicode, font: g.fontName, size: g.fontSize, matrix: g.matrix, advance: g.advanceWidth});
  assert.deepEqual(actual.map(geometry), plain.map(geometry));
  for (const glyph of actual) paint(glyph, "ACDFGHJ".includes(glyph.unicode));
});

it("distinguishes absent outline from false while resolving other font properties", () => {
  const entries = document('<text:p>A</text:p><text:p text:style-name="Child">B<text:span text:style-name="Off">C</text:span>D</text:p>',
    style("Parent", "paragraph", 'style:text-outline="true"') +
    style("Child", "paragraph", 'style:text-combine="none" style:text-scale="100%" fo:font-variant="normal" fo:text-transform="none"', "Parent") +
    style("Off", "text", 'style:text-outline="false"'));
  const blocks = odtPdfBlocks(entries["content.xml"], new Map(Object.entries(entries)));
  assert.deepEqual(blocks.map(block => block.text), ["A", "BCD"]);
  assert.deepEqual(blocks[0]!.styles, []);
  assert.deepEqual(blocks[1]!.styles!.map(({start, end, outline}) => ({start, end, outline})), [
    {start: 0, end: 1, outline: true}, {start: 1, end: 2, outline: false}, {start: 2, end: 3, outline: true}
  ]);
});
