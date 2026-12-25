import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const document = (body: string, styles = "", automatic = "") => createStoredZipArchive({
  "mimetype": encode("application/vnd.oasis.opendocument.text"),
  "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
});
function convert(input: Uint8Array) {
  const original = input.slice(), files = new Map([["/input.odt", input], ["/output/input.pdf", encode("previous PDF")]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual([...files.keys()], ["/input.odt", "/output/input.pdf"]);
  assert.deepEqual(files.get("/input.odt"), original);
  const pdf = PdfDocument.load(files.get("/output/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}

// Recorded actual @matbee/libreoffice-converter 2.7.2 WASM, LibreOfficeDev 24.8.8.0.0:
// all characters use LiberationSans at 12pt. The nested sample is blue Before,
// black Inner, blue After. These are glyph RGB checks, not whole-page parity.
const recorded = [
  {name: "black", color: "000000", rgb: [0, 0, 0]},
  {name: "red", color: "ff0000", rgb: [1, 0, 0]},
  {name: "blue", color: "0000ff", rgb: [0, 0, 1]},
  {name: "inherited", color: "0000ff", rgb: [0, 0, 1]},
  {name: "nested-reset", color: "0000ff", rgb: [0, 0, 1]}
];
for (const sample of recorded) it(`paints recorded synchronous ODT ${sample.name} character RGB`, () => {
  const text = sample.name === "nested-reset" ? 'Before<text:span text:style-name="Reset">Inner</text:span>After' : "BeforeAfter AVATAR MiWi 0123";
  const common = 'fo:font-family="Arial" fo:font-size="12pt" fo:font-weight="normal" style:letter-kerning="false"';
  const named = sample.name === "inherited" ? style("Parent", "paragraph", `fo:color="#${sample.color}"`) : "";
  const automatic = style("P", "paragraph", "", sample.name === "inherited" ? "Parent" : "") +
    style("T", "text", common + (named ? "" : ` fo:color="#${sample.color}"`)) + style("Reset", "text", 'fo:color="#000000"');
  const glyphs = convert(document(`<text:p text:style-name="P"><text:span text:style-name="T">${text}</text:span></text:p>`, named, automatic)).glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), sample.name === "nested-reset" ? "BeforeInnerAfter" : text);
  for (const [index, glyph] of glyphs.entries()) {
    const [r, g, b] = sample.name === "nested-reset" && index >= 6 && index < 11 ? [0, 0, 0] : sample.rgb;
    assert.deepEqual(glyph.color, {r, g, b}, `character ${index}`);
    assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
    assert.equal(glyph.fontSize, 12);
  }
});

it("inherits color-only direct and named paragraph/text styles and restores nested black resets", () => {
  const named = style("Blue", "paragraph", 'fo:color="#0000FF"') + style("BlueText", "text", 'fo:color="#0000ff"') + style("Black", "text", 'fo:color="#000000"');
  const automatic = style("Direct", "paragraph", 'fo:color="#ff0000"') + style("Child", "paragraph", "", "Blue") + style("Span", "text", "", "BlueText") + style("Off", "paragraph", 'fo:color="#000000"', "Blue");
  const glyphs = convert(document('<text:p text:style-name="Direct">A</text:p><text:p text:style-name="Child">B<text:span text:style-name="Black">C<text:span>D</text:span><text:span text:style-name="Span">E</text:span>F</text:span>G</text:p><text:p>H<text:span text:style-name="Span">I</text:span>J</text:p><text:p text:style-name="Off">K</text:p>', named, automatic)).glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFGHIJK");
  assert.deepEqual(glyphs.map(g => [g.color.r, g.color.g, g.color.b]), [[1, 0, 0], [0, 0, 1], [0, 0, 0], [0, 0, 0], [0, 0, 1], [0, 0, 0], [0, 0, 1], [0, 0, 0], [0, 0, 1], [0, 0, 0], [0, 0, 0]]);
});

it("inherits paragraph default color through absent and invalid properties while explicit black resets", () => {
  const styles = '<style:default-style style:family="paragraph"><style:text-properties fo:color="#0000ff"/></style:default-style>' +
    style("Black", "paragraph", 'fo:color="#000000"') + style("Reset", "text", 'fo:color="#000000"') + style("Invalid", "text", 'fo:color="#zzzzzz"') + style("Short", "text", 'fo:color="#f00"');
  const glyphs = convert(document('<text:p>A<text:span>B</text:span><text:span text:style-name="Missing">C</text:span><text:span text:style-name="Reset">D<text:span text:style-name="Invalid">E</text:span></text:span>F<text:span text:style-name="Short">G</text:span></text:p><text:p text:style-name="Black">H</text:p><text:p>I</text:p>', styles)).glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFGHI");
  for (const glyph of glyphs) assert.deepEqual(glyph.color, {r: 0, g: 0, b: "DEH".includes(glyph.unicode) ? 0 : 1});
});

it("keeps glyph RGB separate from underline/background and preserves all other glyph properties", () => {
  const body = '<text:p text:style-name="Body">Before<text:span text:style-name="Reset">Inner</text:span>After</text:p>';
  const common = 'fo:font-family="Courier New" fo:font-size="12pt" fo:font-weight="bold" fo:font-style="oblique" fo:background-color="#00ff00" style:text-underline-style="solid" style:text-underline-color="#ff0000"';
  const colored = convert(document(body, style("Body", "paragraph", common + ' fo:color="#0000ff"') + style("Reset", "text", 'fo:color="#000000"')));
  const black = convert(document(body, style("Body", "paragraph", common + ' fo:color="#000000"') + style("Reset", "text", 'fo:color="#000000"')));
  assert.equal(colored.glyphs.map(g => g.unicode).join(""), "BeforeInnerAfter");
  for (const [index, glyph] of colored.glyphs.entries()) {
    const control = black.glyphs[index]!;
    assert.deepEqual(glyph.outline?.fillColor, glyph.color, "the outline uses the glyph RGB");
    assert.deepEqual({...glyph, color: control.color, outline: {...glyph.outline, fillColor: control.outline?.fillColor}}, control, "color leaves face, size, outlines and geometry intact");
    assert.equal(glyph.fontName.split("+").at(-1), "LiberationMono-BoldItalic");
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: index >= 6 && index < 11 ? 0 : 1});
  }
  assert.ok(colored.paths.length > 0);
  assert.ok(colored.paths.every(path => path.strokeColor?.r === 1 && path.strokeColor.g === 0 && path.strokeColor.b === 0));
  for (const glyph of colored.glyphs) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = (page: typeof colored) => page.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle;
    }).map(path => ({color: path.strokeColor, width: path.strokeWidth, y: path.segments.map(segment => "y" in segment ? segment.y : undefined)}));
    assert.equal(strokes(colored).length, 1, `underline beneath ${glyph.unicode}`);
    assert.deepEqual(strokes(colored), strokes(black), "color boundaries preserve underline paint and position");
  }
});

for (const family of ["paragraph", "text"]) it(`bounds cyclic ${family} color inheritance without replacing original or existing PDF`, () => {
  const input = document(family === "paragraph" ? '<text:p text:style-name="Cycle">B</text:p>' : '<text:p><text:span text:style-name="Cycle">B</text:span></text:p>',
    style("Cycle", family, 'fo:color="#0000ff"', "Parent") + style("Parent", family, 'fo:color="#000000"', "Cycle"));
  const original = input.slice(), previous = encode("previous PDF"), files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes(`Invalid ODT ${family === "paragraph" ? "paragraph" : "font"} style inheritance cycle`));
  assert.deepEqual([...files], [["/input.odt", original], ["/input.pdf", previous]]);
});

it("leaves presentation glyph color outside the Word change", () => {
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content ${namespaces} xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"><office:automatic-styles>${style("Blue", "paragraph", 'fo:color="#0000ff"')}</office:automatic-styles><office:body><office:presentation><draw:page><text:p text:style-name="Blue">Before</text:p></draw:page></office:presentation></office:body></office:document-content>`)});
  const files = new Map([["/input.odp", input]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odp"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "Before");
  assert.ok(glyphs.every(g => g.color.r === 0 && g.color.g === 0 && g.color.b === 0));
});
