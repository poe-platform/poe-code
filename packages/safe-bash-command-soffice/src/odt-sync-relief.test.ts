import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";
import { odtPdfBlocks } from "./odt-blocks.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, relief = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties${relief ? ` style:font-relief="${relief}"` : ""}/></style:style>`;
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
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(page.extractText().split("\n").join(""), glyphs.filter(g => g.actualText !== "").map(g => g.unicode).join(""));
  return glyphs;
}
function paint(glyphs: readonly PdfPlacedGlyph[], embossed: string, engraved: string) {
  const foreground = glyphs.filter(g => g.actualText !== ""), relief = glyphs.filter(g => g.actualText === "");
  assert.equal(relief.map(g => g.unicode).join(""), foreground.filter(g => (embossed + engraved).includes(g.unicode)).map(g => g.unicode).join(""));
  for (const glyph of foreground) {
    const enabled = (embossed + engraved).includes(glyph.unicode);
    assert.deepEqual(glyph.color, enabled ? {r: 1, g: 1, b: 1} : {r: 0, g: 0, b: 0});
    assert.equal(glyph.renderMode ?? 0, 0);
  }
  for (const glyph of relief) {
    const source = foreground.find(g => g.unicode === glyph.unicode)!, offset = embossed.includes(glyph.unicode) ? 0.3 : -0.3;
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    assert.equal(glyph.fontName, source.fontName);
    assert.equal(glyph.fontSize, source.fontSize);
    assert.ok(Math.abs(glyph.matrix[4] - source.matrix[4] - offset) < 0.00001);
    assert.ok(Math.abs(glyph.baselineY - source.baselineY + offset) < 0.00001);
    assert.ok(glyphs.indexOf(glyph) < glyphs.indexOf(source));
  }
  return foreground;
}

for (const effect of ["embossed", "engraved"] as const) {
  it(`preserves synchronous ODT ${effect} automatic, named and span styles`, () => {
    const named = style("Parent", "paragraph", effect);
    const automatic = style("Direct", "paragraph", effect) + style("Child", "paragraph", "", "Parent") +
      style("Span", "text", effect) + style("Off", "text", "none") + style("OffP", "paragraph", "none", "Parent");
    const body = '<text:p>A</text:p><text:p text:style-name="Direct">B</text:p><text:p text:style-name="Child">C</text:p><text:p>D<text:span text:style-name="Span">E</text:span>F</text:p><text:p text:style-name="Direct">G<text:span text:style-name="Off">H</text:span>I</text:p><text:p text:style-name="OffP">J</text:p>';
    const foreground = paint(convert(document(body, named, automatic)), effect === "embossed" ? "BCEGI" : "", effect === "engraved" ? "BCEGI" : "");
    assert.equal(foreground.map(g => g.unicode).join(""), "ABCDEFGHIJ");
  });

  it(`resolves synchronous ${effect} defaults and nested resets without changing geometry`, () => {
    const styles = (enabled: boolean) => `<style:default-style style:family="paragraph"><style:text-properties style:font-relief="${enabled ? effect : "none"}"/></style:default-style>` +
      style("Parent", "paragraph", enabled ? effect : "none") + style("Child", "paragraph", "", "Parent") +
      style("OffP", "paragraph", "none", "Parent") + style("OffChild", "paragraph", "", "OffP") +
      style("On", "text", enabled ? effect : "none") + style("OnChild", "text", "", "On") +
      style("Off", "text", "none", "On") + style("OffChild", "text", "", "Off");
    const body = '<text:p text:style-name="Child">A<text:span text:style-name="OffChild">B<text:span text:style-name="OnChild">C<text:span>D</text:span></text:span>E</text:span>F<text:span text:style-name="Off"/>G</text:p><text:p>H</text:p><text:p text:style-name="OffChild">I<text:span text:style-name="On">J</text:span>K</text:p>';
    const actual = convert(document(body, styles(true))), plain = convert(document(body, styles(false)));
    const foreground = paint(actual, effect === "embossed" ? "ACDFGHJ" : "", effect === "engraved" ? "ACDFGHJ" : "");
    assert.equal(foreground.map(g => g.unicode).join(""), "ABCDEFGHIJK");
    const geometry = (g: PdfPlacedGlyph) => ({text: g.unicode, font: g.fontName, size: g.fontSize, matrix: g.matrix, advance: g.advanceWidth});
    assert.deepEqual(foreground.map(geometry), plain.map(geometry));
  });
}

it("lets the closest synchronous relief mode replace inherited modes and restores neighboring text", () => {
  const styles = '<style:default-style style:family="paragraph"><style:text-properties style:font-relief="engraved"/></style:default-style>' +
    style("Emboss", "paragraph", "embossed") + style("Child", "paragraph", "", "Emboss") +
    style("Emboss", "text", "embossed") + style("Engrave", "text", "engraved", "Emboss") +
    style("Invalid", "text", "unknown", "Engrave") + style("Off", "text", "none", "Engrave");
  const body = '<text:p text:style-name="Child">A<text:span text:style-name="Invalid">B<text:span text:style-name="Off">C</text:span>D</text:span>E</text:p><text:p>F</text:p>';
  const foreground = paint(convert(document(body, styles)), "AE", "BDF");
  assert.equal(foreground.map(g => g.unicode).join(""), "ABCDEF");
});

it("distinguishes absent relief from explicit none while resolving other font properties", () => {
  const entries = document('<text:p>A</text:p><text:p text:style-name="Child">B<text:span text:style-name="Off">C</text:span>D</text:p>',
    style("Parent", "paragraph", "embossed") +
    '<style:style style:name="Child" style:family="paragraph" style:parent-style-name="Parent"><style:text-properties style:text-shadow="none" style:text-outline="false" style:text-combine="none" style:text-scale="100%" fo:font-variant="normal" fo:text-transform="none"/></style:style>' +
    style("Off", "text", "none"));
  const blocks = odtPdfBlocks(entries["content.xml"], new Map(Object.entries(entries)));
  assert.deepEqual(blocks.map(block => block.text), ["A", "BCD"]);
  assert.deepEqual(blocks[0]!.styles, []);
  assert.deepEqual(blocks[1]!.styles!.map(({start, end, emboss, imprint}) => ({start, end, emboss, imprint})), [
    {start: 0, end: 1, emboss: true, imprint: false}, {start: 1, end: 2, emboss: false, imprint: false}, {start: 2, end: 3, emboss: true, imprint: false}
  ]);
});
