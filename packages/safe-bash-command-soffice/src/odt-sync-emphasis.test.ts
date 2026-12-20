import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";
import { odtPdfBlocks } from "./odt-blocks.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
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
  return pdf.getPage(0).evaluateDisplayList();
}

for (const spelling of ["dot above", "dot", "above dot", "dot  above"])
it(`preserves synchronous ${JSON.stringify(spelling)} emphasis from automatic, named and span styles and explicit resets`, () => {
  const enabled = `style:text-emphasize="${spelling}"`, off = 'style:text-emphasize="none"';
  const plain = convert(document('<text:p>Test</text:p>', ""));
  for (const mode of ["direct", "inherited", "span", "reset", "off"]) {
    const marked = spelling !== "dot  above" && ["direct", "inherited", "span"].includes(mode);
    const named = style("Parent", "paragraph", mode === "inherited" ? enabled : "");
    const automatic = style("P", "paragraph", mode === "direct" || mode === "reset" ? enabled : mode === "off" ? off : "", "Parent") +
      style("T", "text", mode === "span" ? enabled : off);
    const body = `<text:p text:style-name="P">${mode === "span" || mode === "reset" ? '<text:span text:style-name="T">Test</text:span>' : "Test"}</text:p>`;
    const actual = convert(document(body, named, automatic));
    assert.equal(actual.glyphs.map(g => g.unicode).join(""), "Test");
    assert.equal(actual.paths.length, marked ? 4 : 0, mode);
    for (const [index, glyph] of actual.glyphs.entries()) {
      const control = plain.glyphs[index]!;
      assert.equal(glyph.fontName, control.fontName);
      assert.equal(glyph.fontSize, control.fontSize);
      assert.deepEqual(glyph.color, control.color);
      assert.ok(Math.abs(glyph.matrix[4] - control.matrix[4]) < 1e-8);
      assert.ok(Math.abs(glyph.advanceWidth - control.advanceWidth) < 1e-8);
      assert.ok(Math.abs(control.baselineY - glyph.baselineY - (marked ? 3.1 : 0)) < 0.051, mode);
    }
    for (const path of actual.paths) {
      const points = path.segments.flatMap(segment => "x" in segment ? [segment] : []);
      assert.ok(Math.abs(Math.max(...points.map(p => p.x)) - Math.min(...points.map(p => p.x)) - 1.6) < 0.051);
      assert.equal(path.segments.filter(segment => segment.kind === "close").length, 1);
      assert.deepEqual(path.fillColor, {r: 0, g: 0, b: 0});
    }
  }
});

it("restores synchronous emphasis through defaults and nested resets without marking spaces or neighbors", () => {
  const styles = '<style:default-style style:family="paragraph"><style:text-properties style:text-emphasize="dot above"/></style:default-style>' +
    style("On", "text", 'style:text-emphasize="dot above"') + style("Child", "text", "", "On") +
    style("Off", "text", 'style:text-emphasize="none"', "On") + style("OffChild", "text", "", "Off") +
    style("Off", "paragraph", 'style:text-emphasize="none"') + style("OffChild", "paragraph", "", "Off");
  const body = '<text:p>A <text:span text:style-name="OffChild">B<text:span text:style-name="Child">C<text:span>D</text:span></text:span>E</text:span> F</text:p><text:p text:style-name="OffChild">G<text:span text:style-name="On">H</text:span>I</text:p>';
  const actual = convert(document(body, styles));
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "A BCDE FGHI");
  const marked = actual.glyphs.filter(g => "ACDFH".includes(g.unicode));
  assert.equal(actual.paths.length, marked.length);
  for (const [index, path] of actual.paths.entries()) {
    const glyph = marked[index]!;
    const points = path.segments.flatMap(segment => "x" in segment ? [segment] : []);
    const center = (Math.min(...points.map(p => p.x)) + Math.max(...points.map(p => p.x))) / 2;
    assert.ok(center > glyph.matrix[4] && center < glyph.matrix[4] + glyph.advanceWidth, glyph.unicode);
    assert.ok(Math.min(...points.map(p => p.y)) > glyph.baselineY + glyph.fontSize, glyph.unicode);
  }
});

it("distinguishes absent emphasis from none alongside combined text", () => {
  const entries = document('<text:p>A</text:p><text:p text:style-name="Child">B<text:span text:style-name="Off">C</text:span>D</text:p>',
    style("Parent", "paragraph", 'style:text-emphasize="dot above" style:text-combine="lines"') + style("Child", "paragraph", "", "Parent") +
    style("Off", "text", 'style:text-emphasize="none"'));
  const blocks = odtPdfBlocks(entries["content.xml"], new Map(Object.entries(entries)));
  assert.deepEqual(blocks.map(block => block.text), ["A", "BCD"]);
  assert.deepEqual(blocks[0]!.styles, []);
  assert.deepEqual(blocks[1]!.styles!.map(({start, end, emphasis, combine}) => ({start, end, emphasis, combine})), [
    {start: 0, end: 1, emphasis: 1, combine: true}, {start: 1, end: 2, emphasis: 0, combine: true}, {start: 2, end: 3, emphasis: 1, combine: true}
  ]);
});

it("preserves dot below across synchronous style inheritance, overrides and nested resets", () => {
  const entries = document('<text:p text:style-name="Child">A<text:span text:style-name="Off">B</text:span>C</text:p>',
    style("Above", "paragraph", 'style:text-emphasize="dot above"') +
    style("Below", "paragraph", 'style:text-emphasize="dot below"', "Above") + style("Child", "paragraph", "", "Below") +
    style("Off", "text", 'style:text-emphasize="none"'));
  assert.deepEqual(odtPdfBlocks(entries["content.xml"], new Map(Object.entries(entries)))[0]!.styles!.map(({emphasis}) => emphasis), [4, 0, 4]);
  const actual = convert(entries);
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "ABC");
  assert.equal(actual.paths.length, 2);
  for (const path of actual.paths) {
    assert.equal(path.segments.filter(segment => segment.kind === "close").length, 1);
    assert.ok(path.segments.every(segment => !("y" in segment) || segment.y < actual.glyphs[0]!.baselineY));
  }
});
