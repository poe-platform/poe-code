import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";
import { odtPdfBlocks } from "./odt-blocks.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const double = 'style:text-line-through-style="solid" style:text-line-through-type="double"';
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
function strikes(page: ReturnType<typeof convert>, enabled: string, single = "") {
  for (const glyph of page.glyphs) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const paths = page.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y > glyph.baselineY && start.y < glyph.baselineY + 9;
    });
    assert.equal(paths.length, enabled.includes(glyph.unicode) ? 2 : single.includes(glyph.unicode) ? 1 : 0, glyph.unicode);
    for (const path of paths) {
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
      assert.ok(path.strokeWidth! > 0);
    }
    if (paths.length === 2) assert.notEqual((paths[0]!.segments[0] as {y: number}).y, (paths[1]!.segments[0] as {y: number}).y);
  }
}

it("preserves synchronous double strikes from automatic, named and span styles", () => {
  const named = style("Parent", "paragraph", double);
  const automatic = style("Direct", "paragraph", double) + style("Child", "paragraph", "", "Parent") +
    style("On", "text", double) + style("Off", "text", 'style:text-line-through-type="none"') +
    style("Single", "text", 'style:text-line-through-style="solid" style:text-line-through-type="single"') +
    style("OffP", "paragraph", 'style:text-line-through-style="none"', "Parent");
  const body = '<text:p>A</text:p><text:p text:style-name="Direct">B</text:p><text:p text:style-name="Child">C</text:p><text:p>D<text:span text:style-name="On">E</text:span>F</text:p><text:p text:style-name="Direct">G<text:span text:style-name="Off">H</text:span>I<text:span text:style-name="Single">J</text:span>K</text:p><text:p text:style-name="OffP">L</text:p>';
  const page = convert(document(body, named, automatic));
  assert.equal(page.glyphs.map(g => g.unicode).join(""), "ABCDEFGHIJKL");
  strikes(page, "BCEGIK", "J");
});

it("resolves synchronous strike defaults and nested resets without changing neighboring glyphs", () => {
  const styles = (enabled: boolean) => {
    const properties = enabled ? double : 'style:text-line-through-style="none"';
    return `<style:default-style style:family="paragraph"><style:text-properties ${properties}/></style:default-style>` +
      style("Parent", "paragraph", properties) + style("Child", "paragraph", "", "Parent") +
      style("OffP", "paragraph", 'style:text-line-through-type="none"', "Parent") + style("OffChild", "paragraph", "", "OffP") +
      style("On", "text", properties) + style("OnChild", "text", "", "On") +
      style("Off", "text", 'style:text-line-through-style="none"', "On") + style("OffChild", "text", "", "Off");
  };
  const body = '<text:p text:style-name="Child">A<text:span text:style-name="OffChild">B<text:span text:style-name="OnChild">C<text:span>D</text:span></text:span>E</text:span>F<text:span text:style-name="Off"/>G</text:p><text:p>H</text:p><text:p text:style-name="OffChild">I<text:span text:style-name="On">J</text:span>K</text:p>';
  const actual = convert(document(body, styles(true))), plain = convert(document(body, styles(false)));
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "ABCDEFGHIJK");
  assert.deepEqual(actual.glyphs, plain.glyphs);
  assert.equal(plain.paths.length, 0);
  strikes(actual, "ACDFGHJ");
});

it("distinguishes absent strike from explicit false while resolving other font properties", () => {
  const entries = document('<text:p>A</text:p><text:p text:style-name="Child">B<text:span text:style-name="Off">C</text:span>D</text:p>',
    style("Parent", "paragraph", double) +
    style("Child", "paragraph", 'style:text-underline-style="none" style:font-relief="none" style:text-shadow="none" style:text-outline="false" style:text-combine="none" style:text-scale="100%" fo:font-variant="normal" fo:text-transform="none"', "Parent") +
    style("Off", "text", 'style:text-line-through-type="none"'));
  const blocks = odtPdfBlocks(entries["content.xml"], new Map(Object.entries(entries)));
  assert.deepEqual(blocks.map(block => block.text), ["A", "BCD"]);
  assert.deepEqual(blocks[0]!.styles, []);
  assert.deepEqual(blocks[1]!.styles!.map(({start, end, strike}) => ({start, end, strike})), [
    {start: 0, end: 1, strike: "double"}, {start: 1, end: 2, strike: false}, {start: 2, end: 3, strike: "double"}
  ]);
});
