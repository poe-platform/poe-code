import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const decoration = (width: string, type = "single") => `style:text-line-through-style="solid" style:text-line-through-type="${type}" style:text-line-through-width="${width}"`;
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
function compare(actual: ReturnType<typeof convert>, plain: ReturnType<typeof convert>, bold: string, single: string, double = "") {
  assert.deepEqual(actual.glyphs, plain.glyphs, "strike width preserves glyphs, positions, fonts and colors");
  for (const glyph of actual.glyphs) {
    // Strike ink starts at the body glyph paint origin.
    const left = glyph.matrix[4], middle = left + glyph.advanceWidth / 2;
    const strokes = (page: typeof actual) => page.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y > glyph.baselineY && start.y < glyph.baselineY + 9;
    // Compare world-space origins within each glyph. Bold/auto boundaries
    // can split the continuous control; recorded portion tests check ends.
    }).map(path => ({...path, strokeMatrix: path.strokeMatrix?.slice(0, 4), segments: path.segments.slice(0, 1).map(point => "x" in point
      ? {...point, x: Math.round(Math.max(left, Math.min(left + glyph.advanceWidth, point.x)) * 1e6) / 1e6} : point)}));
    const paths = strokes(actual), controls = strokes(plain);
    assert.equal(paths.length, double.includes(glyph.unicode) ? 2 : (bold + single).includes(glyph.unicode) ? 1 : 0, glyph.unicode);
    if (!bold.includes(glyph.unicode)) assert.deepEqual(paths, controls, "auto/off/double and neighboring text stay unchanged");
    else {
      assert.equal(paths.length, controls.length);
      assert.ok(paths[0]!.strokeWidth! > controls[0]!.strokeWidth!, `bold width at ${glyph.unicode}`);
      // A bold/auto boundary can complete a portion inside the word, while
      // the all-auto control stays continuous. Recorded portion widths are
      // checked in odt-strike-portions; compare their unchanged origins here.
      const start = paths[0]!.segments[0], controlStart = controls[0]!.segments[0];
      assert.ok(start?.kind === "move" && controlStart?.kind === "move");
      assert.equal(start.x, controlStart.x);
      assert.deepEqual(paths[0]!.strokeColor, controls[0]!.strokeColor);
      assert.deepEqual(paths[0]!.dashArray ?? [], []);
    }
  }
}

it("preserves synchronous bold strike from direct, named, inherited and span styles with auto/off controls", () => {
  const named = style("Parent", "paragraph", decoration("bold"));
  const automatic = style("Direct", "paragraph", decoration("bold")) + style("Child", "paragraph", "", "Parent") +
    style("On", "text", decoration("bold")) + style("Reset", "text", decoration("auto")) +
    style("ResetP", "paragraph", decoration("auto"), "Parent") + style("Off", "paragraph", 'style:text-line-through-style="none"', "Parent");
  const body = '<text:p>A</text:p><text:p text:style-name="Direct">B</text:p><text:p text:style-name="Child">C</text:p><text:p>D<text:span text:style-name="On">E</text:span>F</text:p><text:p text:style-name="Direct">G<text:span text:style-name="Reset">H</text:span>I</text:p><text:p text:style-name="ResetP">J</text:p><text:p text:style-name="Off">K</text:p>';
  const actual = convert(body, named, automatic), plain = convert(body, named.replaceAll('width="bold"', 'width="auto"'), automatic.replaceAll('width="bold"', 'width="auto"'));
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "ABCDEFGHIJK");
  compare(actual, plain, "BCEGI", "HJ");
});

it("inherits default bold strike and restores nested spans around auto, double and explicit-off resets", () => {
  const styles = `<style:default-style style:family="paragraph"><style:text-properties ${decoration("bold")}/></style:default-style>` +
    style("On", "text", decoration("bold")) + style("Child", "text", "", "On") + style("Reset", "text", decoration("auto"), "On") +
    style("Off", "text", 'style:text-line-through-type="none"', "On") + style("OffChild", "text", "", "Off") +
    style("Double", "text", decoration("bold", "double"));
  const body = '<text:p>A<text:span text:style-name="Reset">B<text:span text:style-name="Child">C<text:span>D</text:span></text:span>E</text:span>F<text:span text:style-name="OffChild">G</text:span>H<text:span text:style-name="Double">I</text:span>J<text:span text:style-name="Reset"/>K</text:p><text:p>L</text:p>';
  const actual = convert(body, styles), plain = convert(body, styles.replaceAll('width="bold"', 'width="auto"'));
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "ABCDEFGHIJKL");
  compare(actual, plain, "ACDFHJKL", "BE", "I");
});

// Blank-start/end boundaries exercise both synchronous physical portion loops.
// Equivalent inherited spans must keep the same glyphs as auto-width strike.
for (const [family, size] of [["Times New Roman", 12], ["Arial", 18], ["Courier New", 18]] as const)
it(`preserves synchronous nested span glyphs and space origins in ${family}`, () => {
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="${size}pt" ${decoration("auto")} style:text-underline-style="solid" style:text-underline-color="#D02030"/></style:default-style>`;
  const styles = defaults + style("Mark", "text", decoration("bold")) + style("Child", "text", "", "Mark");
  const body = '<text:p>A<text:span text:style-name="Mark"> B<text:span text:style-name="Child">C</text:span> </text:span>D<text:tab/>E</text:p>';
  const actual = convert(body, styles), control = convert(body, styles.replaceAll('width="bold"', 'width="auto"'));
  assert.deepEqual(actual.glyphs, control.glyphs);
});
