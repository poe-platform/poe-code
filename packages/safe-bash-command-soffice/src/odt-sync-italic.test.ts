import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
  const original = input.slice(), files = new Map([["/input.odt", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual([...files.keys()], ["/input.odt", "/output/input.pdf"]);
  assert.deepEqual(files.get("/input.odt"), original);
  return PdfDocument.load(files.get("/output/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
}
function outline(glyph: ReturnType<typeof convert>[number]) {
  assert.ok(glyph.outline?.segments.length);
  // Cancel translation before rounding; stabilize exact half-way font units
  // against the sub-ulp error introduced by the fractional paint origin.
  const segments = glyph.outline.segments.map(segment => Object.fromEntries(Object.entries(segment)
    .map(([key, value]) => [key, typeof value === "number" ? Math.round((value - glyph.matrix[key.startsWith("x") ? 4 : 5]) / glyph.fontSize * 1e6 + 1e-9) / 1e6 : value])));
  return createHash("sha256").update(JSON.stringify(segments)).digest("hex");
}

// Recorded actual @matbee/libreoffice-converter 2.7.2 WASM, LibreOfficeDev 24.8.8.0.0.
// Normal/italic at 12/24pt; oblique selects the same italic outlines and advances.
// B outlines normalized by origin and size, rounded to 6 places. Origins exclude
// the separately tracked page/paragraph placement differences.
const recorded = [
  {family: "Arial", font: "LiberationSans", normal: "1125272f47aa103e400ab0c9cd99775803f3f88e776cf68c84ee46c651d3feb6", italic: "44f7588d2be61de2335565e111854b2d0aa91595d24e795cfb1c803584d2bdb5", origins: [0, 7.992, 14.664, 17.988, 24.66, 28.656]},
  {family: "Courier New", font: "LiberationMono", normal: "ce944422ca6d60915eab3a67d3f6291543c83360fe560d4e5e3e4c1a75c74e58", italic: "3b69f5f5e4052eabc07b4d084979bf92b7d2997919a33e843a267b8dfdfca36b", origins: [0, 7.2, 14.4, 21.6, 28.8, 36]}
];
for (const reference of recorded) for (const size of [12, 24]) for (const posture of ["normal", "italic", "oblique"] as const)
it(`selects recorded synchronous ODT ${reference.family} ${size}pt ${posture} outlines and advances`, () => {
  const text = "BeforeAfter AVATAR MiWi 0123";
  const glyphs = convert(document('<text:p><text:span text:style-name="T">' + text + '</text:span></text:p>', "",
    style("T", "text", `fo:font-family="${reference.family}" fo:font-size="${size}pt" fo:font-style="${posture}" style:letter-kerning="false"`)));
  assert.equal(glyphs.map(g => g.unicode).join(""), text);
  const expectedFont = reference.font + (posture === "normal" ? "" : "-Italic");
  assert.ok(glyphs.every(g => g.fontName.split("+").at(-1) === expectedFont && g.fontSize === size));
  assert.equal(outline(glyphs[0]!), reference[posture === "normal" ? "normal" : "italic"]);
  for (let i = 0; i < reference.origins.length; i++)
    assert.ok(Math.abs(glyphs[i]!.matrix[4] - glyphs[0]!.matrix[4] - reference.origins[i]! * size / 12) < 0.01, `glyph ${i} uses recorded advance`);
});

it("inherits posture-only named paragraph/text styles and restores italic around nested normal resets", () => {
  const named = style("Base", "paragraph", 'fo:font-style="italic"') + style("SpanBase", "text", 'fo:font-style="oblique"') + style("Reset", "text", 'fo:font-style="normal"');
  const automatic = style("Direct", "paragraph", 'fo:font-style="italic"') + style("Child", "paragraph", "", "Base") + style("Span", "text", "", "SpanBase") + style("Off", "paragraph", 'fo:font-style="normal"', "Base");
  const glyphs = convert(document('<text:p text:style-name="Direct">A</text:p><text:p text:style-name="Child">B<text:span text:style-name="Reset">C<text:span>D</text:span><text:span text:style-name="Span">E</text:span>F</text:span>G</text:p><text:p>H<text:span text:style-name="Span">I</text:span>J</text:p><text:p text:style-name="Off">K</text:p>', named, automatic));
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFGHIJK");
  assert.deepEqual(glyphs.map(g => g.fontName.includes("Oblique")), [true, true, false, false, true, false, true, false, true, false, false]);
});

it("uses paragraph defaults through unstyled and missing spans while preserving explicit normal", () => {
  const styles = '<style:default-style style:family="paragraph"><style:text-properties fo:font-style="italic"/></style:default-style>' +
    style("Normal", "paragraph", 'fo:font-style="normal"') + style("Reset", "text", 'fo:font-style="normal"') + style("Unknown", "text", 'fo:font-style="unsupported"');
  const glyphs = convert(document('<text:p>A<text:span>B</text:span><text:span text:style-name="Missing">C</text:span><text:span text:style-name="Reset">D<text:span text:style-name="Unknown">E</text:span></text:span>F</text:p><text:p text:style-name="Normal">G</text:p><text:h>H<text:span text:style-name="Reset">I</text:span>J</text:h>', styles));
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFGHIJ");
  assert.deepEqual(glyphs.map(g => g.fontName.includes("Oblique")), [true, true, true, false, false, true, false, true, false, true]);
  assert.deepEqual(glyphs.map(g => g.fontName.includes("Bold")), [false, false, false, false, false, false, false, true, true, true]);
});

for (const {family, font} of recorded)
it(`keeps all four selected ${family} faces through nested weight and posture resets`, () => {
  const common = style("Body", "paragraph", `fo:font-family="${family}" fo:font-size="12pt" fo:font-weight="bold" fo:font-style="italic" style:letter-kerning="false"`) +
    style("Upright", "text", 'fo:font-style="normal"') + style("Regular", "text", 'fo:font-weight="normal"') + style("Slanted", "text", 'fo:font-style="oblique"');
  const glyphs = convert(document('<text:p text:style-name="Body">Before<text:span text:style-name="Upright">Before<text:span text:style-name="Regular">Before<text:span text:style-name="Slanted">Before</text:span>Before</text:span>Before</text:span>Before</text:p>', common));
  assert.equal(glyphs.map(g => g.unicode).join(""), "Before".repeat(7));
  const faces = ["-BoldItalic", "-Bold", "", "-Italic", "", "-Bold", "-BoldItalic"];
  const normalOrigins = family === "Arial" ? [0, 7.992, 14.664, 17.988, 24.66, 28.656] : [0, 7.2, 14.4, 21.6, 28.8, 36];
  const boldOrigins = family === "Arial" ? [0, 8.664, 15.336, 19.332, 26.652, 31.32] : normalOrigins;
  for (let run = 0; run < faces.length; run++) for (let i = 0; i < 6; i++) {
    const glyph = glyphs[run * 6 + i]!;
    assert.equal(glyph.fontName.split("+").at(-1), font + faces[run]);
    const origins = faces[run]!.includes("Bold") ? boldOrigins : normalOrigins;
    assert.ok(Math.abs(glyph.matrix[4] - glyphs[run * 6]!.matrix[4] - origins[i]!) < 0.02);
  }
  assert.equal(new Set([0, 6, 12, 18].map(i => outline(glyphs[i]!))).size, 4);
  for (const [original, restored] of [[0, 36], [6, 30], [12, 24]]) for (let i = 0; i < 6; i++) {
    assert.equal(outline(glyphs[original! + i]!), outline(glyphs[restored! + i]!));
    assert.ok(Math.abs(glyphs[original! + i]!.advanceWidth - glyphs[restored! + i]!.advanceWidth) < 1e-9);
  }
});

for (const family of ["paragraph", "text"])
it(`bounds cyclic ${family} posture inheritance without replacing source or previous PDF`, () => {
  const input = document(family === "paragraph" ? '<text:p text:style-name="Cycle">B</text:p>' : '<text:p><text:span text:style-name="Cycle">B</text:span></text:p>',
    style("Cycle", family, 'fo:font-style="italic"', "Parent") + style("Parent", family, 'fo:font-style="normal"', "Cycle"));
  const original = input.slice(), previous = encode("previous PDF"), files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes(`Invalid ODT ${family === "paragraph" ? "paragraph" : "font"} style inheritance cycle`));
  assert.deepEqual([...files], [["/input.odt", original], ["/input.pdf", previous]]);
});

it("leaves presentation posture outside the Word change", () => {
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content ${namespaces} xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"><office:automatic-styles>${style("Slanted", "paragraph", 'fo:font-style="italic" fo:font-size="12pt"')}</office:automatic-styles><office:body><office:presentation><draw:page><text:p text:style-name="Slanted">Before</text:p></draw:page></office:presentation></office:body></office:document-content>`)});
  const files = new Map([["/input.odp", input]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odp"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "Before");
  assert.ok(glyphs.every(g => g.fontName === "Helvetica"));
});
