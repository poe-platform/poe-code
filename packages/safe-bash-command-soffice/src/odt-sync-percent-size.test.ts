import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";
import { odtPdfBlocks } from "./odt-blocks.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, size = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties${size ? ` fo:font-size="${size}"` : ""}/></style:style>`;
const document = (body: string, named: string, automatic = "", commonAutomatic = "") => ({
  "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${named}</office:styles><office:automatic-styles>${commonAutomatic}</office:automatic-styles></office:document-styles>`)
});
function convert(entries: ReturnType<typeof document>) {
  const input = createStoredZipArchive(entries), original = input.slice();
  const files = new Map([["/input.odt", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.odt"), original);
  assert.deepEqual([...files.keys()].sort(), ["/input.odt", "/output/input.pdf"]);
  const pdf = PdfDocument.load(files.get("/output/input.pdf")!);
  assert.equal(pdf.getPageCount(), 1);
  return pdf.getPage(0).evaluateDisplayList();
}

// Recorded LibreOffice WASM 2.7.2 semantics: only named paragraph styles apply
// percentages. The separate PDF rounding of 8.25pt to 8.3pt is outside import.
for (const base of [18, 11]) for (const percent of [150, 75])
it(`sync ODT resolves ${percent}% of ${base}pt through named parents and preserves controls`, () => {
  const named = (size: string) => style("Base", "paragraph", `${base}pt`) + style("Derived", "paragraph", size, "Base") + style("Intermediate", "paragraph", "", "Derived") + style("NamedSpan", "text", `${percent}%`);
  const automatic = style("Plain", "paragraph", "", "Base") + style("Direct", "paragraph", `${percent}%`, "Base") +
    style("Inherited", "paragraph", "", "Derived") + style("Child", "paragraph", "", "Intermediate") +
    style("Span", "text", `${percent}%`) + style("Reset", "text", `${base}pt`) +
    style("Absolute", "paragraph", `${base}pt`, "Base") + style("Off", "paragraph", `${base}pt`, "Derived");
  const body = ["Plain", "Direct", "Inherited", "Child", "Absolute", "Off", "CommonAuto"].map(name => `<text:p text:style-name="${name}">Abc Def</text:p>`).join("") +
    '<text:p text:style-name="Plain"><text:span text:style-name="Span">Abc Def</text:span></text:p><text:p text:style-name="Inherited"><text:span text:style-name="Reset">Abc Def</text:span></text:p><text:p text:style-name="Plain"><text:span text:style-name="NamedSpan">Abc Def</text:span></text:p>';
  const commonAutomatic = style("CommonAuto", "paragraph", `${percent}%`, "Base");
  const actual = convert(document(body, named(`${percent}%`), automatic, commonAutomatic));
  const absolute = convert(document(body, named(`${base * percent / 100}pt`), automatic, commonAutomatic));
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "Abc Def".repeat(10));
  const lines = [...new Set(actual.glyphs.map(g => g.baselineY))].map(y => actual.glyphs.filter(g => g.baselineY === y));
  assert.equal(lines.length, 10);
  for (const [index, glyphs] of lines.entries()) for (const glyph of glyphs) {
    assert.equal(glyph.fontSize, index === 2 || index === 3 ? base * percent / 100 : base, `paragraph ${index}`);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
  }
  assert.deepEqual(actual.glyphs, absolute.glyphs);
});

for (const base of [undefined, 18]) it(`sync ODT composes percentages against ${base ?? "implicit 11"}pt defaults`, () => {
  const defaults = base === undefined ? "" : `<style:default-style style:family="paragraph"><style:text-properties fo:font-size="${base}pt"/></style:default-style>`;
  const named = defaults + style("Large", "paragraph", "150%") + style("Empty", "paragraph", "", "Large") +
    style("Small", "paragraph", "75%", "Empty") + style("Reset", "paragraph", "12pt", "Small");
  const sizes = [1.5, 1.5, 1.125].map(scale => (base ?? 11) * scale).concat(12);
  const entries = document(["Large", "Empty", "Small", "Reset"].map(name => `<text:p text:style-name="${name}">Abc Def</text:p>`).join(""), named);
  assert.deepEqual(odtPdfBlocks(entries["content.xml"], new Map(Object.entries(entries))).map(block => block.styles?.[0]?.size), sizes);
  assert.deepEqual([...new Set(convert(entries).glyphs.map(g => g.fontSize))], [...new Set(sizes)]);
});

for (const percent of [150, 75]) it(`sync ODT wraps ${percent}% using the resolved size and line height`, () => {
  const body = `<text:p text:style-name="Child">${"Abc Def ".repeat(24)}</text:p><text:p text:style-name="Base">Next</text:p>`;
  const named = (size: string) => style("Base", "paragraph", "18pt") + style("Derived", "paragraph", size, "Base");
  const automatic = style("Child", "paragraph", "", "Derived");
  const actual = convert(document(body, named(`${percent}%`), automatic));
  const absolute = convert(document(body, named(`${18 * percent / 100}pt`), automatic));
  assert.ok(new Set(actual.glyphs.map(g => g.baselineY)).size > 2);
  assert.equal(actual.glyphs[0]!.fontSize, 18 * percent / 100);
  assert.deepEqual(actual.glyphs, absolute.glyphs);
});

it("sync ODT retains cycle detection with relative sizes", () => {
  const entries = document('<text:p text:style-name="Cycle">Abc Def</text:p>', style("Cycle", "paragraph", "150%", "Cycle"));
  assert.throws(() => odtPdfBlocks(entries["content.xml"], new Map(Object.entries(entries))), /Invalid ODT paragraph style inheritance cycle/);
});
