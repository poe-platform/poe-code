import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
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
  return pdf.getPage(0).evaluateDisplayList();
}
function underlines(page: ReturnType<typeof convert>, enabled: string, pattern: string, single = "") {
  for (const glyph of page.glyphs) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const paths = page.paths.filter(path => {
      const points = path.segments.filter(segment => segment.kind === "move" || segment.kind === "line" || segment.kind === "cubic");
      return points.some(point => point.x < middle) && points.some(point => point.x > middle)
        && points.every(point => point.y < glyph.baselineY && point.y > glyph.baselineY - 9);
    });
    const patterned = enabled.includes(glyph.unicode);
    assert.equal(paths.length, Number(patterned || single.includes(glyph.unicode)), glyph.unicode);
    for (const path of paths) {
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
      assert.ok(path.strokeWidth! > 0);
      assert.equal(path.segments.some(segment => segment.kind === "cubic"), patterned && pattern === "wave", glyph.unicode);
      assert.deepEqual(path.dashArray ?? [], !patterned || pattern === "wave" ? [] : pattern === "dotted" ? [path.strokeWidth] : [4 * path.strokeWidth!, 2 * path.strokeWidth!]);
    }
  }
}

for (const [pattern, kind] of [["wave", 4], ["dotted", 5], ["dash", 6]] as const) {
  const properties = `style:text-underline-style="${pattern}" style:text-underline-type="single"`;

  it(`preserves synchronous ${pattern} underlines from automatic, named and span styles`, () => {
    const named = style("Parent", "paragraph", properties);
    const automatic = style("Direct", "paragraph", properties) + style("Child", "paragraph", "", "Parent") +
      style("On", "text", properties) + style("Off", "text", 'style:text-underline-type="none"') +
      style("Single", "text", 'style:text-underline-style="solid" style:text-underline-type="single"') +
      style("OffP", "paragraph", 'style:text-underline-style="none"', "Parent");
    const body = '<text:p>A</text:p><text:p text:style-name="Direct">B</text:p><text:p text:style-name="Child">C</text:p><text:p>D<text:span text:style-name="On">E</text:span>F</text:p><text:p text:style-name="Direct">G<text:span text:style-name="Off">H</text:span>I<text:span text:style-name="Single">J</text:span>K</text:p><text:p text:style-name="OffP">L</text:p>';
    const page = convert(document(body, named, automatic));
    assert.equal(page.glyphs.map(g => g.unicode).join(""), "ABCDEFGHIJKL");
    underlines(page, "BCEGIK", pattern, "J");
  });

  it(`resolves synchronous ${pattern} underline defaults and nested resets without changing neighboring glyphs`, () => {
    const styles = (enabled: boolean) => {
      const effect = enabled ? properties : 'style:text-underline-style="none"';
      return `<style:default-style style:family="paragraph"><style:text-properties ${effect}/></style:default-style>` +
        style("Parent", "paragraph", effect) + style("Child", "paragraph", "", "Parent") +
        style("OffP", "paragraph", 'style:text-underline-type="none"', "Parent") + style("OffChild", "paragraph", "", "OffP") +
        style("On", "text", effect) + style("OnChild", "text", "", "On") +
        style("Off", "text", 'style:text-underline-style="none"', "On") + style("OffChild", "text", "", "Off");
    };
    const body = '<text:p text:style-name="Child">A<text:span text:style-name="OffChild">B<text:span text:style-name="OnChild">C<text:span>D</text:span></text:span>E</text:span>F<text:span text:style-name="Off"/>G</text:p><text:p>H</text:p><text:p text:style-name="OffChild">I<text:span text:style-name="On">J</text:span>K</text:p>';
    const actual = convert(document(body, styles(true))), plain = convert(document(body, styles(false)));
    assert.equal(actual.glyphs.map(g => g.unicode).join(""), "ABCDEFGHIJK");
    assert.deepEqual(actual.glyphs, plain.glyphs);
    assert.equal(plain.paths.length, 0);
    underlines(actual, "ACDFGHJ", pattern);
  });

  it(`distinguishes absent ${pattern} underline from zero while resolving other font properties`, () => {
    const entries = document('<text:p>A</text:p><text:p text:style-name="Child">B<text:span text:style-name="Off">C</text:span>D</text:p>',
      style("Parent", "paragraph", properties) +
      style("Child", "paragraph", 'style:font-relief="none" style:text-shadow="none" style:text-outline="false" style:text-combine="none" style:text-scale="100%" fo:font-variant="normal" fo:text-transform="none"', "Parent") +
      style("Off", "text", 'style:text-underline-type="none"'));
    const blocks = odtPdfBlocks(entries["content.xml"], new Map(Object.entries(entries)));
    assert.deepEqual(blocks.map(block => block.text), ["A", "BCD"]);
    assert.deepEqual(blocks[0]!.styles, []);
    assert.deepEqual(blocks[1]!.styles!.map(({start, end, underline}) => ({start, end, underline})), [
      {start: 0, end: 1, underline: kind}, {start: 1, end: 2, underline: 0}, {start: 2, end: 3, underline: kind}
    ]);
  });
}
