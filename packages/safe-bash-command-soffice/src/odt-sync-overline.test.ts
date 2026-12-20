import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";
import { odtPdfBlocks } from "./odt-blocks.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
const enabled = 'style:text-overline-style="solid" style:text-overline-type="single" style:text-overline-width="auto"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
function convert(body: string, styles: string, automatic = "") {
  const input = createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
  }), original = input.slice();
  const files = new Map([["/input.odt", input], ["/output/input.pdf", encode("previous PDF")]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.odt"), original);
  assert.deepEqual([...files.keys()], ["/input.odt", "/output/input.pdf"]);
  const pdf = PdfDocument.load(files.get("/output/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}
function compare(actual: ReturnType<typeof convert>, plain: ReturnType<typeof convert>, overlined: string, underline = false) {
  assert.deepEqual(actual.glyphs, plain.glyphs, "overline preserves glyphs, positions, fonts and colors");
  for (const glyph of actual.glyphs) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = actual.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y > glyph.baselineY && start.y < glyph.baselineY + glyph.fontSize;
    });
    assert.equal(strokes.length, overlined.includes(glyph.unicode) ? 1 : 0, glyph.unicode);
    for (const path of strokes) {
      assert.equal(path.strokeWidth, 0.6);
      assert.deepEqual(path.strokeColor, glyph.color);
      assert.deepEqual(path.dashArray ?? [], []);
    }
    if (underline) for (const page of [actual, plain]) assert.ok(page.paths.some(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y < glyph.baselineY && start.y > glyph.baselineY - 3;
    }), `underline stays beneath ${glyph.unicode}`);
  }
}

it("retains synchronous direct, named, inherited and span overlines with explicit resets and plain neighbors", () => {
  const named = style("Parent", "paragraph", enabled);
  const automatic = style("Direct", "paragraph", enabled) + style("Child", "paragraph", "", "Parent") +
    style("On", "text", enabled) + style("Reset", "text", 'style:text-overline-style="none"') +
    style("Off", "paragraph", 'style:text-overline-type="none"', "Parent");
  const body = '<text:p>A</text:p><text:p text:style-name="Direct">B</text:p><text:p text:style-name="Child">C</text:p><text:p>D<text:span text:style-name="On">E</text:span>F</text:p><text:p text:style-name="Direct">G<text:span text:style-name="Reset">H</text:span>I</text:p><text:p text:style-name="Off">J</text:p><text:p text:style-name="Parent">K</text:p>';
  const actual = convert(body, named, automatic), plain = convert(body, named.replaceAll('overline-style="solid"', 'overline-style="none"').replaceAll('overline-type="single"', 'overline-type="none"'), automatic.replaceAll('overline-style="solid"', 'overline-style="none"').replaceAll('overline-type="single"', 'overline-type="none"'));
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "ABCDEFGHIJK");
  assert.equal(plain.paths.length, 0);
  compare(actual, plain, "BCEGIK");
});

it("inherits default overlines and restores nested spans independently of underlines", () => {
  const styles = `<style:default-style style:family="paragraph"><style:text-properties ${enabled} style:text-underline-style="solid"/></style:default-style>` +
    style("On", "text", 'style:text-overline-style="solid"') + style("Child", "text", "", "On") +
    style("Reset", "text", 'style:text-overline-style="none"', "On") +
    style("Off", "text", 'style:text-overline-type="none"', "On") + style("OffChild", "text", "", "Off");
  const body = '<text:p>A<text:span text:style-name="Reset">B<text:span text:style-name="Child">C<text:span>D</text:span></text:span>E</text:span>F<text:span text:style-name="OffChild">G</text:span>H<text:span text:style-name="Reset"/>I</text:p><text:p>J</text:p>';
  const actual = convert(body, styles), plain = convert(body, styles.replaceAll('overline-style="solid"', 'overline-style="none"').replaceAll('overline-type="single"', 'overline-type="none"'));
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "ABCDEFGHIJ");
  compare(actual, plain, "ACDFHIJ", true);
});

it("keeps synchronous overlines across spaces, wrapping and shaped text without moving glyphs", () => {
  const styles = style("On", "paragraph", enabled);
  for (const text of ["Test Test ".repeat(15).trimEnd(), "ÁB"]) {
    const body = `<text:p text:style-name="On">${text}</text:p>`;
    const actual = convert(body, styles), plain = convert(body, styles.replaceAll('overline-style="solid"', 'overline-style="none"').replaceAll('overline-type="single"', 'overline-type="none"'));
    assert.equal(actual.glyphs.map(g => g.unicode).join("").replaceAll(" ", ""), text.replaceAll(" ", "").normalize("NFC"));
    if (text.includes(" ")) assert.ok(new Set(actual.glyphs.map(g => g.baselineY)).size > 1, "text wraps");
    compare(actual, plain, text.normalize("NFC"));
  }
});


it("preserves absent and explicit-off overlines while resolving neighboring properties", () => {
  const styles = style("On", "paragraph", enabled) + style("Child", "paragraph", 'style:text-combine="none" style:text-scale="100%"', "On") +
    style("Off", "text", 'style:text-overline-style="none"');
  const content = encode(`<office:document-content ${namespaces}><office:automatic-styles>${styles}</office:automatic-styles><office:body><office:text><text:p>A</text:p><text:p text:style-name="Child">B<text:span text:style-name="Off">C</text:span>D</text:p></office:text></office:body></office:document-content>`);
  const blocks = odtPdfBlocks(content, new Map());
  assert.deepEqual(blocks.map(block => block.text), ["A", "BCD"]);
  assert.deepEqual(blocks[0]!.styles, []);
  assert.deepEqual(blocks[1]!.styles!.map(({start, end, overline}) => ({start, end, overline})), [
    {start: 0, end: 1, overline: true}, {start: 1, end: 2, overline: false}, {start: 2, end: 3, overline: true}
  ]);
});
