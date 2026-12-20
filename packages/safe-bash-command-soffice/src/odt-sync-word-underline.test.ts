import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const underline = 'style:text-underline-style="solid" style:text-underline-type="single"';
const words = 'style:text-underline-mode="skip-white-space"';
const continuous = 'style:text-underline-mode="continuous"';
function convert(body: string, styles: string, automatic = "") {
  const input = createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
  }), original = input.slice();
  const files = new Map([["/input.odt", input], ["/output/input.pdf", encode("previous PDF")]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  assert.deepEqual([...files.keys()], ["/input.odt", "/output/input.pdf"]);
  const pdf = PdfDocument.load(files.get("/output/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}
// Word boundaries restart text matrices with sub-micro-point serialization differences.
const appearance = (glyph: PdfPlacedGlyph) => ({text: glyph.unicode, font: glyph.fontName, size: glyph.fontSize, color: glyph.color,
  matrix: glyph.matrix.map(value => Math.round(value * 1e6) / 1e6), advance: Math.round(glyph.advanceWidth * 1e6) / 1e6});
function underlines(page: ReturnType<typeof convert>, wordSpaces: string, off = "") {
  for (const [index, glyph] of page.glyphs.entries()) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const paths = page.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y < glyph.baselineY && start.y > glyph.baselineY - 3;
    });
    const preceding = page.glyphs[index - 1]?.unicode ?? "";
    const skipped = off.includes(glyph.unicode) || glyph.unicode === " " && (wordSpaces.includes(preceding) || off.includes(preceding));
    assert.equal(paths.length, skipped ? 0 : 1, `glyph ${index} (${glyph.unicode})`);
    for (const path of paths) {
      assert.deepEqual(path.strokeColor, glyph.color);
      assert.ok(path.strokeWidth! > 0);
    }
  }
}

it("skips spaces in synchronous ODT underlines from direct, inherited and span styles", () => {
  const styles = `<style:default-style style:family="paragraph"><style:text-properties ${underline}/></style:default-style>` + style("Parent", "paragraph", words);
  const automatic = style("Direct", "paragraph", words) + style("Child", "paragraph", "", "Parent") +
    style("Span", "text", words) + style("Reset", "text", continuous) + style("ResetP", "paragraph", continuous, "Parent");
  const body = '<text:p>A A</text:p><text:p text:style-name="Direct">B B</text:p><text:p text:style-name="Child">C C</text:p><text:p><text:span text:style-name="Span">D D</text:span></text:p><text:p text:style-name="Direct"><text:span text:style-name="Reset">E E</text:span></text:p><text:p text:style-name="ResetP">F F</text:p>';
  const actual = convert(body, styles, automatic), plain = convert(body, styles.replaceAll(words, continuous), automatic.replaceAll(words, continuous));
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "A AB BC CD DE EF F");
  assert.deepEqual(actual.glyphs.map(appearance), plain.glyphs.map(appearance));
  underlines(plain, "");
  underlines(actual, "BCD");
});

it("inherits default word mode independently of underline style and restores nested resets", () => {
  const styles = `<style:default-style style:family="paragraph"><style:text-properties ${words}/></style:default-style>` +
    style("On", "paragraph", underline) + style("Child", "paragraph", "", "On") +
    style("Reset", "paragraph", continuous, "On") + style("ResetChild", "paragraph", "", "Reset") +
    style("Words", "text", words) + style("WordsChild", "text", "", "Words") +
    style("Reset", "text", continuous, "Words") + style("ResetChild", "text", "", "Reset") +
    style("Invalid", "text", 'style:text-underline-mode="invalid"') +
    style("Off", "text", 'style:text-underline-style="none"');
  const body = '<text:p>Z Z</text:p><text:p text:style-name="Child">A A<text:span text:style-name="ResetChild">B B<text:span>C C</text:span><text:span text:style-name="WordsChild">D D<text:span>E E</text:span></text:span>F F</text:span>G G<text:span text:style-name="Off">H H</text:span>I I<text:span text:style-name="Invalid">J J</text:span></text:p><text:p text:style-name="ResetChild">K K</text:p><text:p text:style-name="On">L L</text:p>';
  const actual = convert(body, styles), plain = convert(body, styles.replaceAll(words, continuous));
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "Z ZA AB BC CD DE EF FG GH HI IJ JK KL L");
  assert.deepEqual(actual.glyphs.map(appearance), plain.glyphs.map(appearance));
  underlines(plain, "", "ZH");
  underlines(actual, "ADEGIJL", "ZH");
});
