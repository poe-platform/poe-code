import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";
import { odtPdfBlocks } from "./odt-blocks.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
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

// Recorded LibreOffice WASM 2.7.2: signed differences apply only to named
// paragraph styles. Automatic styles and text spans inherit the base unchanged.
for (const base of [18, 11]) for (const delta of [4, -4])
it(`sync ODT resolves ${delta}pt against ${base}pt and preserves controls`, () => {
  const relative = `style:font-size-rel="${delta}pt"`, absolute = `fo:font-size="${base}pt"`;
  const named = (properties: string) => style("Base", "paragraph", absolute) + style("Derived", "paragraph", properties, "Base") +
    style("Intermediate", "paragraph", "", "Derived") + style("NamedSpan", "text", relative);
  const automatic = style("Plain", "paragraph", "", "Base") + style("Direct", "paragraph", relative, "Base") +
    style("Inherited", "paragraph", "", "Derived") + style("Child", "paragraph", "", "Intermediate") +
    style("Span", "text", relative) + style("Reset", "text", absolute) +
    style("Absolute", "paragraph", absolute, "Base") + style("Off", "paragraph", absolute, "Derived");
  const body = ["Plain", "Direct", "Inherited", "Child", "Absolute", "Off", "CommonAuto"].map(name => `<text:p text:style-name="${name}">Abc Def</text:p>`).join("") +
    '<text:p text:style-name="Plain"><text:span text:style-name="Span">Abc Def</text:span></text:p><text:p text:style-name="Inherited"><text:span text:style-name="Reset">Abc Def</text:span></text:p><text:p text:style-name="Plain"><text:span text:style-name="NamedSpan">Abc Def</text:span></text:p>';
  const commonAutomatic = style("CommonAuto", "paragraph", relative, "Base");
  const actual = convert(document(body, named(relative), automatic, commonAutomatic));
  const expected = convert(document(body, named(`fo:font-size="${base + delta}pt"`), automatic, commonAutomatic));
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "Abc Def".repeat(10));
  const lines = [...new Set(actual.glyphs.map(g => g.baselineY))].map(y => actual.glyphs.filter(g => g.baselineY === y));
  assert.equal(lines.length, 10);
  for (const [index, glyphs] of lines.entries()) for (const glyph of glyphs) {
    assert.equal(glyph.fontSize, index === 2 || index === 3 ? base + delta : base, `paragraph ${index}`);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
  }
  assert.deepEqual(actual.glyphs, expected.glyphs);
});

for (const base of [undefined, 18]) it(`sync ODT composes signed differences against ${base ?? "implicit 11"}pt defaults`, () => {
  const defaults = base === undefined ? "" : `<style:default-style style:family="paragraph"><style:text-properties fo:font-size="${base}pt"/></style:default-style>`;
  const named = defaults + style("Large", "paragraph", 'style:font-size-rel="+4pt"') + style("Empty", "paragraph", "", "Large") +
    style("Small", "paragraph", 'style:font-size-rel="-8pt"', "Empty") + style("Reset", "paragraph", 'fo:font-size="12pt" style:font-size-rel="4pt"', "Small");
  const sizes = [4, 4, -4].map(delta => (base ?? 11) + delta).concat(12);
  const entries = document(["Large", "Empty", "Small", "Reset"].map(name => `<text:p text:style-name="${name}">Abc Def</text:p>`).join(""), named);
  assert.deepEqual(odtPdfBlocks(entries["content.xml"], new Map(Object.entries(entries))).map(block => block.styles?.[0]?.size), sizes);
  assert.deepEqual([...new Set(convert(entries).glyphs.map(g => g.fontSize))], [...new Set(sizes)]);
});

for (const delta of [4, -4]) it(`sync ODT wraps ${delta}pt adjustments using resolved size and line height`, () => {
  const body = `<text:p text:style-name="Child">${"Abc Def ".repeat(24)}</text:p><text:p text:style-name="Base">Next</text:p>`;
  const named = (properties: string) => style("Base", "paragraph", 'fo:font-size="18pt"') + style("Derived", "paragraph", properties, "Base");
  const automatic = style("Child", "paragraph", "", "Derived");
  const actual = convert(document(body, named(`style:font-size-rel="${delta}pt"`), automatic));
  const expected = convert(document(body, named(`fo:font-size="${18 + delta}pt"`), automatic));
  assert.ok(new Set(actual.glyphs.map(g => g.baselineY)).size > 2);
  assert.equal(actual.glyphs[0]!.fontSize, 18 + delta);
  assert.deepEqual(actual.glyphs, expected.glyphs);
});

it("sync ODT rejects a nonpositive adjusted size and retains cycle detection", () => {
  for (const [name, properties, parent, error] of [
    ["Invalid", 'style:font-size-rel="-11pt"', "", /Invalid ODT font size/],
    ["Cycle", 'style:font-size-rel="4pt"', "Cycle", /Invalid ODT paragraph style inheritance cycle/]
  ] as const) {
    const entries = document(`<text:p text:style-name="${name}">Abc Def</text:p>`, style(name, "paragraph", properties, parent));
    assert.throws(() => odtPdfBlocks(entries["content.xml"], new Map(Object.entries(entries))), error);
  }
});

it("sync ODT composes signed differences and percentages in parent order", () => {
  const named = style("Base", "paragraph", 'fo:font-size="18pt"') +
    style("Plus", "paragraph", 'style:font-size-rel="+4pt"', "Base") +
    style("Zero", "paragraph", 'style:font-size-rel="0pt"', "Plus") +
    style("Percent", "paragraph", 'fo:font-size="150%"', "Base") +
    style("PercentThenDelta", "paragraph", 'style:font-size-rel="-4pt"', "Percent") +
    style("DeltaThenPercent", "paragraph", 'fo:font-size="150%"', "Plus");
  const cases = [["Plus", 22], ["Zero", 22], ["PercentThenDelta", 23], ["DeltaThenPercent", 33]] as const;
  const body = cases.map(([name]) => `<text:p text:style-name="${name}">Abc Def</text:p>`).join("");
  const actual = convert(document(body, named));
  const expected = convert(document(body, cases.map(([name, size]) => style(name, "paragraph", `fo:font-size="${size}pt"`)).join("")));
  assert.deepEqual([...new Set(actual.glyphs.map(g => g.fontSize))], [22, 23, 33]);
  assert.deepEqual(actual.glyphs, expected.glyphs);
});
