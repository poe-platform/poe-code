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
  const original = input.slice(), files = new Map([["/input.odt", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.odt"), original);
  assert.deepEqual([...files.keys()], ["/input.odt", "/output/input.pdf"]);
  return PdfDocument.load(files.get("/output/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM: Arial uses LiberationSans
// and Courier New uses LiberationMono, with -Bold for all four authored targets.
// First six Arial glyph origins relative to B at 12pt; 24pt doubles these.
// Family fidelity and page origins are independent of this weight regression.
const origins = {normal: [0, 7.992, 14.664, 17.988, 24.66, 28.656], bold: [0, 8.664, 15.336, 19.332, 26.652, 31.32]};
for (const family of ["Arial", "Courier New"]) for (const size of [12, 24]) for (const weight of ["normal", "bold"] as const)
it(`preserves synchronous ODT ${family} ${size}pt ${weight} face, text and size`, () => {
  const text = "BeforeAfter AVATAR MiWi 0123";
  const glyphs = convert(document('<text:p><text:span text:style-name="T">' + text + '</text:span></text:p>', "",
    style("T", "text", `fo:font-family="${family}" fo:font-size="${size}pt" fo:font-weight="${weight}" style:letter-kerning="false"`)));
  assert.equal(glyphs.map(g => g.unicode).join(""), text);
  assert.ok(glyphs.every(g => g.fontSize === size));
  assert.ok(glyphs.every(g => g.fontName.includes("Bold") === (weight === "bold")));
  if (family === "Arial") for (let i = 0; i < 6; i++)
    assert.ok(Math.abs(glyphs[i]!.matrix[4] - glyphs[0]!.matrix[4] - origins[weight][i]! * size / 12) < 0.1, `glyph ${i} uses the selected face's advance`);
});

it("resolves direct paragraph weight, named paragraph/text parents and nested normal resets", () => {
  const on = 'fo:font-weight="bold"', off = 'fo:font-weight="normal"';
  const named = style("Base", "paragraph", on) + style("SpanBase", "text", on) + style("Reset", "text", off);
  const automatic = style("Direct", "paragraph", on) + style("Child", "paragraph", "", "Base") + style("Span", "text", "", "SpanBase") + style("Off", "paragraph", off, "Base");
  const glyphs = convert(document('<text:p text:style-name="Direct">A</text:p><text:p text:style-name="Child">B<text:span text:style-name="Reset">C<text:span>D</text:span><text:span text:style-name="Span">E</text:span>F</text:span>G</text:p><text:p>H<text:span text:style-name="Span">I</text:span>J</text:p><text:p text:style-name="Off">K</text:p>', named, automatic));
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFGHIJK");
  assert.deepEqual(glyphs.map(g => g.fontName.includes("Bold")), [true, true, false, false, true, false, true, false, true, false, false]);
});

it("applies paragraph defaults while explicit normal resets heading and paragraph weight", () => {
  const styles = '<style:default-style style:family="paragraph"><style:text-properties fo:font-weight="bold"/></style:default-style>' +
    style("Normal", "paragraph", 'fo:font-weight="normal"') + style("Reset", "text", 'fo:font-weight="normal"');
  const glyphs = convert(document('<text:p>A</text:p><text:p text:style-name="Normal">B</text:p><text:h text:style-name="Normal">C</text:h><text:h>D<text:span text:style-name="Reset">E</text:span>F</text:h>', styles));
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEF");
  assert.deepEqual(glyphs.map(g => g.fontName.includes("Bold")), [true, false, false, true, false, true]);
  const implicit = convert(document('<text:h>A<text:span text:style-name="Reset">B</text:span>C</text:h><text:p>D</text:p>', style("Reset", "text", 'fo:font-weight="normal"')));
  assert.deepEqual(implicit.map(g => g.fontName.includes("Bold")), [true, false, true, false]);
});

it("uses distinct bold glyph outlines and advances, restoring adjacent regular runs", () => {
  const glyphs = convert(document('<text:p>Before<text:span text:style-name="Bold">Before</text:span>Before</text:p>', style("Bold", "text", 'fo:font-weight="bold"')));
  assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeBeforeBefore");
  const outline = (glyph: (typeof glyphs)[number]) => glyph.outline?.segments.map(segment => Object.fromEntries(Object.entries(segment)
    .map(([key, value]) => [key, typeof value === "number" ? Math.round((value - glyph.matrix[key.startsWith("x") ? 4 : 5]) * 1e6) / 1e6 : value])));
  for (let i = 0; i < 6; i++) {
    const plain = glyphs[i]!, bold = glyphs[i + 6]!, restored = glyphs[i + 12]!;
    assert.equal(plain.fontName, restored.fontName);
    assert.ok(Math.abs(plain.advanceWidth - restored.advanceWidth) < 1e-9);
    assert.ok(plain.outline?.segments.length);
    assert.ok(bold.outline?.segments.length);
    assert.notDeepEqual(outline(bold), outline(plain));
    assert.deepEqual(outline(restored), outline(plain));
  }
  assert.notEqual(glyphs[0]!.advanceWidth, glyphs[6]!.advanceWidth);
});

for (const family of ["paragraph", "text"])
it(`bounds cyclic ${family} weight inheritance and preserves source and previous output`, () => {
  const input = document(family === "paragraph" ? '<text:p text:style-name="Cycle">A</text:p>' : '<text:p><text:span text:style-name="Cycle">A</text:span></text:p>', style("Cycle", family, 'fo:font-weight="bold"', "Cycle"));
  const original = input.slice(), previous = encode("previous PDF"), files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes(`Invalid ODT ${family === "paragraph" ? "paragraph" : "font"} style inheritance cycle`));
  assert.deepEqual([...files], [["/input.odt", original], ["/input.pdf", previous]]);
});
