import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const decoration = (width: string, type = "single") => `style:text-underline-style="solid" style:text-underline-type="${type}" style:text-underline-width="${width}" style:text-underline-color="#D02030"`;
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

function compare(actual: ReturnType<typeof convert>, plain: ReturnType<typeof convert>, bold: string, double = "", off = "") {
  assert.deepEqual(actual.glyphs, plain.glyphs, "underline width must not move or repaint glyphs");
  for (const glyph of actual.glyphs) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = (page: typeof actual) => page.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y < glyph.baselineY && start.y > glyph.baselineY - 5;
    });
    const paths = strokes(actual), controls = strokes(plain);
    assert.equal(paths.length, off.includes(glyph.unicode) ? 0 : double.includes(glyph.unicode) ? 2 : 1, glyph.unicode);
    for (const [index, path] of paths.entries()) {
      assert.deepEqual(path.strokeColor, controls[index]!.strokeColor);
      assert.deepEqual(path.dashArray ?? [], []);
      if (bold.includes(glyph.unicode)) {
        assert.equal(path.strokeWidth, 1.2, `heavy stroke beneath ${glyph.unicode}`);
        assert.ok(path.strokeWidth! > controls[index]!.strokeWidth!);
      }
      else {
        assert.equal(path.strokeWidth, controls[index]!.strokeWidth, glyph.unicode);
        assert.deepEqual(path.segments.map(segment => "y" in segment ? segment.y : undefined), controls[index]!.segments.map(segment => "y" in segment ? segment.y : undefined));
      }
    }
  }
}

it("preserves synchronous bold underline in direct, named, inherited and span styles with auto resets", () => {
  const styles = `<style:default-style style:family="paragraph"><style:text-properties ${decoration("auto")}/></style:default-style>` + style("Parent", "paragraph", decoration("bold"));
  const automatic = style("Direct", "paragraph", decoration("bold")) + style("Child", "paragraph", "", "Parent") + style("Span", "text", decoration("bold")) + style("Reset", "text", decoration("auto")) + style("ResetP", "paragraph", decoration("auto"), "Parent");
  const body = '<text:p>A</text:p><text:p text:style-name="Direct">B</text:p><text:p text:style-name="Child">C</text:p><text:p>D<text:span text:style-name="Span">E</text:span>F</text:p><text:p text:style-name="Direct">G<text:span text:style-name="Reset">H</text:span>I</text:p><text:p text:style-name="ResetP">J</text:p>';
  const actual = convert(body, styles, automatic), plain = convert(body, styles.replaceAll('width="bold"', 'width="auto"'), automatic.replaceAll('width="bold"', 'width="auto"'));
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "ABCDEFGHIJ");
  compare(actual, plain, "BCEGI");
});

it("inherits default heavy underlines through nested spans while double and off take precedence", () => {
  const styles = `<style:default-style style:family="paragraph"><style:text-properties ${decoration("bold")}/></style:default-style>` +
    style("Bold", "text", decoration("bold")) + style("Child", "text", "", "Bold") + style("Reset", "text", decoration("auto")) +
    style("Double", "text", decoration("bold", "double")) + style("Off", "text", decoration("bold", "none")) +
    style("OffStyle", "text", 'style:text-underline-style="none" style:text-underline-width="bold"');
  const body = '<text:p>A<text:span text:style-name="Reset">B<text:span text:style-name="Child">C<text:span>D</text:span></text:span>E</text:span>F<text:span text:style-name="Double">G</text:span>H<text:span text:style-name="Off">I</text:span>J<text:span text:style-name="OffStyle">K</text:span>L</text:p><text:p>M</text:p>';
  const actual = convert(body, styles), plain = convert(body, styles.replaceAll('width="bold"', 'width="auto"'));
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "ABCDEFGHIJKLM");
  compare(actual, plain, "ACDFHJLM", "G", "IK");
});
