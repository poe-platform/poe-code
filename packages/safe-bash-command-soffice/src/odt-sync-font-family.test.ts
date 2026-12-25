import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const document = (body: string, styles = "", automatic = "", faces = "", commonFaces = "") => createStoredZipArchive({
  "mimetype": encode("application/vnd.oasis.opendocument.text"),
  "content.xml": encode(`<office:document-content ${namespaces}><office:font-face-decls>${faces}</office:font-face-decls><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:font-face-decls>${commonFaces}</office:font-face-decls><office:styles>${styles}</office:styles></office:document-styles>`)
});
function convert(input: Uint8Array) {
  const original = input.slice(), files = new Map([["/input.odt", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual([...files.keys()], ["/input.odt", "/output/input.pdf"]);
  assert.deepEqual(files.get("/input.odt"), original);
  return PdfDocument.load(files.get("/output/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
}

// Recorded actual @matbee/libreoffice-converter 2.7.2 WASM, LibreOfficeDev 24.8.8.0.0.
// First six glyph origins relative to B, with kerning disabled. Page origins are excluded.
// B outline hashes use coordinates relative to the origin, divided by size, rounded to 6 places.
const recorded = [
  {family: "Arial", font: "LiberationSans", outline: "1125272f47aa103e400ab0c9cd99775803f3f88e776cf68c84ee46c651d3feb6", origins: [0, 7.992, 14.664, 17.988, 24.66, 28.656]},
  {family: "Courier New", font: "LiberationMono", outline: "ce944422ca6d60915eab3a67d3f6291543c83360fe560d4e5e3e4c1a75c74e58", origins: [0, 7.2, 14.4, 21.6, 28.8, 36]}
];
for (const {family, font, outline, origins} of recorded) for (const size of [12, 24])
it(`selects actual synchronous ODT ${family} ${size}pt glyphs and recorded advances`, () => {
  const text = "BeforeAfter AVATAR MiWi 0123";
  const glyphs = convert(document('<text:p><text:span text:style-name="T">' + text + '</text:span></text:p>', "",
    style("T", "text", `fo:font-family="${family}" fo:font-size="${size}pt" fo:font-weight="normal" style:letter-kerning="false"`)));
  assert.equal(glyphs.map(g => g.unicode).join(""), text);
  assert.ok(glyphs.every(g => g.fontName.includes(font) && g.fontSize === size && !g.fontName.includes("Bold")));
  const first = glyphs[0]!;
  const segments = first.outline?.segments.map(segment => Object.fromEntries(Object.entries(segment)
    .map(([key, value]) => [key, typeof value === "number" ? Math.round((value - first.matrix[key.startsWith("x") ? 4 : 5]) / first.fontSize * 1e6) / 1e6 : value])));
  assert.ok(segments?.length);
  assert.equal(createHash("sha256").update(JSON.stringify(segments)).digest("hex"), outline);
  for (let i = 0; i < origins.length; i++)
    assert.ok(Math.abs(glyphs[i]!.matrix[4] - glyphs[0]!.matrix[4] - origins[i]! * size / 12) < 0.01, `glyph ${i} uses recorded advance`);
});

it("inherits families through named paragraphs and spans, with local face references and adjacent overrides", () => {
  const common = style("Base", "paragraph", 'style:font-name="Face" fo:font-size="12pt" fo:font-weight="bold"') +
    style("SpanBase", "text", 'fo:font-family="Arial"') + style("Normal", "text", 'fo:font-weight="normal"');
  const automatic = style("Child", "paragraph", "", "Base") + style("Span", "text", "", "SpanBase") +
    style("Mono", "text", 'style:font-name="Face"') + style("Direct", "paragraph", 'fo:font-family="Arial"', "Base");
  const glyphs = convert(document('<text:p text:style-name="Child">B<text:span text:style-name="Mono">B<text:span text:style-name="Normal">B<text:span text:style-name="Span">B</text:span>B</text:span>B</text:span>B</text:p><text:p text:style-name="Direct">B</text:p>', common, automatic,
    '<style:font-face style:name="Face" svg:font-family="\'Courier New\'"/>', '<style:font-face style:name="Face" svg:font-family="Arial"/>'));
  assert.equal(glyphs.map(g => g.unicode).join(""), "BBBBBBBB");
  assert.deepEqual(glyphs.map(g => g.fontName.includes("LiberationMono")), [false, true, true, false, true, true, false, false]);
  assert.deepEqual(glyphs.map(g => g.fontName.includes("Bold")), [true, true, false, false, false, true, true, true]);
  const outline = (glyph: (typeof glyphs)[number]) => glyph.outline?.segments.map(segment => Object.fromEntries(Object.entries(segment)
    .map(([key, value]) => [key, typeof value === "number" ? Math.round((value - glyph.matrix[key.startsWith("x") ? 4 : 5]) * 1e6) / 1e6 : value])));
  assert.ok(glyphs.every(g => g.outline?.segments.length));
  assert.notDeepEqual(outline(glyphs[2]!), outline(glyphs[3]!));
  assert.notEqual(glyphs[2]!.advanceWidth, glyphs[3]!.advanceWidth);
  assert.deepEqual(outline(glyphs[2]!), outline(glyphs[4]!));
  assert.deepEqual(outline(glyphs[0]!), outline(glyphs[6]!));
});

it("emits family-only styles and inherits paragraph defaults with quoted direct names and missing references", () => {
  const styles = '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Courier New"/></style:default-style>' +
    style("Sans", "text", 'fo:font-family="\'Arial\'"') + style("Missing", "text", 'style:font-name="Missing" fo:font-family="Arial"');
  const glyphs = convert(document('<text:p>B<text:span text:style-name="Sans">B</text:span>B<text:span text:style-name="Missing">B</text:span>B</text:p>', styles));
  assert.deepEqual(glyphs.map(g => g.fontName.includes("LiberationMono")), [true, false, true, false, true]);
  assert.ok(glyphs.every(g => g.fontSize === 11));
});

for (const family of ["paragraph", "text"])
it(`bounds cyclic ${family} family inheritance without replacing source or previous PDF`, () => {
  const input = document(family === "paragraph" ? '<text:p text:style-name="Cycle">B</text:p>' : '<text:p><text:span text:style-name="Cycle">B</text:span></text:p>',
    style("Cycle", family, 'fo:font-family="Arial"', "Cycle"));
  const original = input.slice(), previous = encode("previous PDF"), files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes(`Invalid ODT ${family === "paragraph" ? "paragraph" : "font"} style inheritance cycle`));
  assert.deepEqual([...files], [["/input.odt", original], ["/input.pdf", previous]]);
});

it("keeps presentation font selection outside the Word change", () => {
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content ${namespaces} xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"><office:automatic-styles>${style("Mono", "paragraph", 'fo:font-family="Courier New" fo:font-size="12pt"')}</office:automatic-styles><office:body><office:presentation><draw:page><text:p text:style-name="Mono">Before</text:p></draw:page></office:presentation></office:body></office:document-content>`)});
  const files = new Map([["/input.odp", input]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odp"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "Before");
  assert.ok(glyphs.every(g => g.fontName === "Helvetica"));
});

it("wraps with the selected proportional or monospaced advances", () => {
  const lengths = recorded.map(({family}) => {
    const glyphs = convert(document(`<text:p text:style-name="Body">${"M".repeat(100)}</text:p>`,
      style("Body", "paragraph", `fo:font-family="${family}" fo:font-size="12pt"`)));
    assert.equal(glyphs.map(g => g.unicode).join(""), "M".repeat(100));
    assert.ok(glyphs.at(-1)!.matrix[5] < glyphs[0]!.matrix[5]);
    return glyphs.filter(g => g.matrix[5] === glyphs[0]!.matrix[5]).length;
  });
  assert.ok(lengths[1]! > lengths[0]!, "monospaced M is narrower than proportional M");
});
