import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";
import { odtPdfBlocks } from "./odt-blocks.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
const strike = 'style:text-line-through-style="solid" style:text-line-through-type="single"';
const words = 'style:text-line-through-mode="skip-white-space"';
const continuous = 'style:text-line-through-mode="continuous"';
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
function crossing(page: ReturnType<typeof convert>, glyph: ReturnType<typeof convert>["glyphs"][number]) {
  const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
  return page.paths.filter(path => {
    const [start, end] = path.segments;
    return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y > glyph.baselineY && start.y < glyph.baselineY + 9;
  });
}

for (const type of ["single", "double"])
it(`skips synchronous ${type} strike whitespace in direct, inherited and span styles, restoring continuous resets`, () => {
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties ${strike.replace("single", type)}/></style:default-style>`;
  const styles = defaults + style("Base", "paragraph", words);
  const automatic = style("Direct", "paragraph", words) + style("Child", "paragraph", "", "Base") +
    style("Span", "text", words) + style("Reset", "text", continuous) + style("Off", "paragraph", continuous, "Base");
  const body = '<text:p>Abc Def</text:p><text:p text:style-name="Direct">Abc Def</text:p><text:p text:style-name="Child">Abc Def</text:p><text:p><text:span text:style-name="Span">Abc Def</text:span></text:p><text:p text:style-name="Direct"><text:span text:style-name="Reset">Abc Def</text:span></text:p><text:p text:style-name="Off">Abc Def</text:p>';
  const actual = convert(document(body, styles, automatic));
  const plain = convert(document(body, styles.replaceAll(words, continuous), automatic.replaceAll(words, continuous)));
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "Abc Def".repeat(6));
  assert.deepEqual(actual.glyphs, plain.glyphs);
  for (const [index, glyph] of actual.glyphs.entries()) {
    const row = Math.floor(index / 7), paths = crossing(actual, glyph);
    assert.equal(paths.length, glyph.unicode === " " && row > 0 && row < 4 ? 0 : type === "double" ? 2 : 1, `row ${row}, glyph ${index}`);
    assert.equal(crossing(plain, glyph).length, type === "double" ? 2 : 1);
    for (const path of paths) {
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
      assert.ok(path.strokeWidth! > 0);
    }
  }
});

it("inherits default word strike through nested styles, leaving neighboring text and underlines unchanged", () => {
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties ${strike} ${words} style:text-underline-style="solid"/></style:default-style>`;
  const styles = defaults + style("Reset", "text", continuous) + style("ResetChild", "text", "", "Reset") +
    style("Words", "text", words) + style("WordsChild", "text", "", "Words");
  const body = '<text:p>A A<text:span text:style-name="ResetChild">C C<text:span text:style-name="WordsChild">D D<text:span>D D</text:span></text:span>C C</text:span>B&#160;B ' + 'BB BB '.repeat(15) + '</text:p>';
  const actual = convert(document(body, styles)), plain = convert(document(body, styles.replaceAll(words, continuous)));
  assert.deepEqual(actual.glyphs, plain.glyphs);
  assert.ok(new Set(actual.glyphs.map(g => g.baselineY)).size > 1, "text wraps");
  const underlines = (page: typeof actual) => page.paths.filter(path => {
    const start = path.segments[0];
    return start?.kind === "move" && page.glyphs.some(g => start.y < g.baselineY && start.y > g.baselineY - 5);
  });
  // Run boundaries can split strokes; compare the actual painted intervals.
  const coverage = (page: typeof actual) => {
    const result: {left: number; right: number; y: number; width: number}[] = [];
    for (const path of underlines(page)) {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      const previous = result.at(-1);
      if (previous && previous.y === start.y && previous.width === path.strokeWidth && Math.abs(previous.right - start.x) < 0.001) previous.right = end.x;
      else result.push({left: start.x, right: end.x, y: start.y, width: path.strokeWidth!});
    }
    return result;
  };
  assert.deepEqual(coverage(actual), coverage(plain));
  for (const [index, glyph] of actual.glyphs.entries()) {
    const continuousSpace = glyph.unicode === " " && actual.glyphs[index - 1]?.unicode === "C";
    assert.equal(crossing(actual, glyph).length, glyph.unicode.trim() || continuousSpace ? 1 : 0, `glyph ${index}: ${glyph.unicode}`);
  }
});

it("keeps absent and reset strike modes distinct, including a mode without a decoration", () => {
  const entries = document('<text:p>A</text:p><text:p text:style-name="Words">B<text:span text:style-name="Reset">C</text:span>D</text:p>',
    style("Words", "paragraph", words) + style("Reset", "text", continuous));
  const blocks = odtPdfBlocks(entries["content.xml"], new Map(Object.entries(entries)));
  assert.deepEqual(blocks[0]!.styles, []);
  assert.deepEqual(blocks[1]!.styles!.map(part => ({start: part.start, end: part.end, mode: part.strikeWords})), [
    {start: 0, end: 1, mode: true}, {start: 1, end: 2, mode: false}, {start: 2, end: 3, mode: true}
  ]);
  assert.equal(convert(entries).paths.length, 0);
});

it("skips strike spaces in synchronous shaped text", () => {
  const body = '<text:p text:style-name="Words">אבג דהו</text:p>';
  const actual = convert(document(body, style("Words", "paragraph", `${strike} ${words}`)));
  const plain = convert(document(body, style("Words", "paragraph", `${strike} ${continuous}`)));
  assert.deepEqual(actual.glyphs, plain.glyphs);
  assert.equal(actual.glyphs.filter(g => g.unicode === " ").length, 1);
  for (const glyph of actual.glyphs) {
    assert.equal(crossing(actual, glyph).length, glyph.unicode.trim() ? 1 : 0);
    assert.equal(crossing(plain, glyph).length, 1);
  }
});
