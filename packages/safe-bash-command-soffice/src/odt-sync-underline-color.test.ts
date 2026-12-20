import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const underline = 'style:text-underline-style="solid" style:text-underline-type="single"';
const red = `${underline} style:text-underline-color="#D02030"`;
const reset = `${underline} style:text-underline-color="font-color"`;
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
function colors(page: ReturnType<typeof convert>, colored: string, off = "") {
  for (const glyph of page.glyphs) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const paths = page.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y < glyph.baselineY && start.y > glyph.baselineY - 3;
    });
    assert.equal(paths.length, off.includes(glyph.unicode) ? 0 : 1, glyph.unicode);
    for (const path of paths) {
      const expected = colored.includes(glyph.unicode) ? {r: 208 / 255, g: 32 / 255, b: 48 / 255} : glyph.color;
      for (const channel of ["r", "g", "b"] as const) assert.ok(Math.abs(path.strokeColor![channel] - expected[channel]) < 0.00001, glyph.unicode);
    }
  }
}

function geometry(page: ReturnType<typeof convert>) {
  const lines: {left: number; right: number; y: number; width: number | undefined}[] = [];
  for (const path of page.paths) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    const previous = lines.at(-1);
    // Color boundaries split otherwise continuous PDF strokes.
    if (previous && Math.abs(previous.right - start.x) < 0.00001 && previous.y === start.y && previous.width === path.strokeWidth) previous.right = end.x;
    else lines.push({left: start.x, right: end.x, y: start.y, width: path.strokeWidth});
  }
  return lines;
}

it("preserves synchronous underline color from automatic, named and span styles", () => {
  const styles = `<style:default-style style:family="paragraph"><style:text-properties ${underline}/></style:default-style>` + style("Parent", "paragraph", red);
  const automatic = style("Direct", "paragraph", red) + style("Child", "paragraph", "", "Parent") + style("Span", "text", red) + style("Reset", "text", reset) + style("ResetP", "paragraph", reset, "Parent");
  const body = '<text:p>A</text:p><text:p text:style-name="Direct">B</text:p><text:p text:style-name="Child">C</text:p><text:p>D<text:span text:style-name="Span">E</text:span>F</text:p><text:p text:style-name="Direct">G<text:span text:style-name="Reset">H</text:span>I</text:p><text:p text:style-name="ResetP">J</text:p>';
  const page = convert(body, styles, automatic), plain = convert(body, styles.replaceAll(red, reset), automatic.replaceAll(red, reset));
  assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "ABCDEFGHIJ");
  assert.deepEqual(page.glyphs, plain.glyphs);
  assert.deepEqual(geometry(page), geometry(plain));
  colors(page, "BCEGI");
});

it("resolves default underline color, nested resets and disabled neighboring runs", () => {
  const styles = `<style:default-style style:family="paragraph"><style:text-properties ${red}/></style:default-style>` +
    style("Reset", "paragraph", reset) + style("ResetChild", "paragraph", "", "Reset") +
    style("Red", "text", red) + style("RedChild", "text", "", "Red") +
    style("Reset", "text", reset, "Red") + style("ResetChild", "text", "", "Reset") +
    style("Invalid", "text", 'style:text-underline-color="#ZZ0033"') +
    style("Off", "text", 'style:text-underline-style="none"');
  const body = '<text:p>A<text:span text:style-name="ResetChild">B<text:span>C</text:span><text:span text:style-name="RedChild">D<text:span>E</text:span></text:span>F</text:span>G<text:span text:style-name="Off">H</text:span>I<text:span text:style-name="Invalid">J</text:span></text:p><text:p text:style-name="ResetChild">K</text:p><text:p>L</text:p>';
  const page = convert(body, styles), plain = convert(body, styles.replaceAll(red, reset));
  assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "ABCDEFGHIJKL");
  assert.deepEqual(page.glyphs, plain.glyphs);
  assert.deepEqual(geometry(page), geometry(plain));
  colors(page, "ADEGIJL", "H");
});
