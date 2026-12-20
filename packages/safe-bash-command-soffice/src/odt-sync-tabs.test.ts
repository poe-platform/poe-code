import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";
import { odtPdfBlocks } from "./odt-blocks.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(body: string, {defaults = "", parent = "", child = "", next = "", textStyles = ""} = {}) {
  return {
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P" style:family="paragraph" style:parent-style-name="Parent"><style:paragraph-properties ${child}/></style:style>${textStyles}</office:automatic-styles><office:body><office:text><text:p text:style-name="P">${body}</text:p>${next ? `<text:p text:style-name="P">${next}</text:p>` : ""}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:default-style style:family="paragraph"><style:paragraph-properties ${defaults}/><style:text-properties fo:font-family="Arial" fo:font-size="12pt"/></style:default-style><style:style style:name="Parent" style:family="paragraph">${parent}</style:style></office:styles><office:automatic-styles><style:page-layout style:name="PM"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="72pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="PM"/></office:master-styles></office:document-styles>`)
  };
}
function convert(parts: ReturnType<typeof document>) {
  const input = createStoredZipArchive(parts), original = input.slice();
  const files = new Map([["/input.odt", input], ["/input.pdf", encode("previous PDF")]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
  assert.deepEqual(files.get("/input.odt"), original);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0);
}

// Actual Matbee 2.7.2 WASM / LibreOfficeDev 24.8.8.0.0 recorded glyph origins.
// Writer's unauthored 2cm interval is 56.7pt on its integer-twip grid.
for (const [name, tabs, afterX] of [["plain", 0, 107.428], ["one", 1, 128.8], ["two", 2, 185.5]] as const)
it(`sync ODT matches recorded ${name} explicit-tab origins`, () => {
  const page = convert(document(`Before${"<text:tab/>".repeat(tabs)}After`));
  const glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(page.width, 612); assert.equal(page.height, 792);
  assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeAfter");
  assert.ok(glyphs.every(g => g.fontName.split("+").at(-1) === "LiberationSans" && g.fontSize === 12));
  assert.ok(glyphs.every(g => g.color.r === 0 && g.color.g === 0 && g.color.b === 0));
  for (const [index, x] of [[0, 72.1], [6, afterX]]) {
    assert.ok(Math.abs(glyphs[index!]!.matrix[4] - x!) < 0.0001, `${glyphs[index!]!.matrix[4]} != ${x}`);
    assert.ok(Math.abs(page.height - glyphs[index!]!.matrix[5] - 83.25) < 0.0001);
  }
});

// Authored-grid and style controls exercise the existing layout; these are
// not additional independently recorded WASM samples.
for (const [distance, positions] of [["2cm", [128.8, 185.5]], ["1cm", [128.8, 157.15]], ["1in", [144.1, 216.1]]] as const)
for (const [index, expected] of positions.entries()) it(`sync ODT resolves ${index + 1} tabs with default distance ${distance}`, () => {
  const tabs = index + 1;
  const page = convert(document(`Before${"<text:tab/>".repeat(tabs)}After`, {defaults: `style:tab-stop-distance="${distance}"`}));
  const glyphs = page.evaluateDisplayList().glyphs;
  assert.ok(Math.abs(glyphs[6]!.matrix[4] - expected) < 0.0001);
});

it("sync ODT inherits stops independently of paragraph gaps and resumes the authored default grid", () => {
  const parts = document('A<text:tab/>B<text:tab/>C', {defaults: 'style:tab-stop-distance="2cm" fo:margin-bottom="12pt"',
    parent: '<style:paragraph-properties style:tab-stop-distance="1in"><style:tab-stops><style:tab-stop style:position="90pt"/></style:tab-stops></style:paragraph-properties>',
    child: 'fo:margin-top="6pt"', next: "Next"});
  const page = convert(parts), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCNext");
  for (const [index, x] of [[0, 72.1], [1, 162.1], [2, 216.1], [3, 72.1]]) assert.ok(Math.abs(glyphs[index!]!.matrix[4] - x!) < 0.0001);
  assert.ok(Math.abs(glyphs[0]!.matrix[5] - glyphs[3]!.matrix[5] - 31.8) < 0.0001);
});

it("sync ODT lets a direct distance override inherited and default distances", () => {
  const page = convert(document('Before<text:tab/><text:tab/>After', {defaults: 'style:tab-stop-distance="2cm"',
    parent: '<style:paragraph-properties style:tab-stop-distance="1in"/>', child: 'style:tab-stop-distance="1cm"'}));
  assert.ok(Math.abs(page.evaluateDisplayList().glyphs[6]!.matrix[4] - 157.15) < 0.0001);
});

it("sync ODT resolves authored stops and an explicit empty stop list", () => {
  for (const empty of [false, true]) {
    const parts = document('A<text:tab/>B', {parent: `<style:paragraph-properties><style:tab-stops>${empty ? "" : '<style:tab-stop style:position="90pt"/>'}</style:tab-stops></style:paragraph-properties>`});
    const page = convert(parts);
    assert.ok(Math.abs(page.evaluateDisplayList().glyphs[1]!.matrix[4] - (empty ? 128.8 : 162.1)) < 0.0001);
  }
});

it("sync ODT keeps raw XML tabs on their existing whitespace path", () => {
  const parts = document("Before\tAfter");
  const [block] = odtPdfBlocks(parts["content.xml"], new Map(Object.entries(parts)));
  assert.equal(block!.defaultTabStop, undefined);
  assert.equal(block!.tabStops, undefined);
});

it("sync ODT keeps explicit leading/terminal tabs and scoped formatting beside counted spaces", () => {
  const parts = document('<text:tab/>Before<text:span text:style-name="T"><text:tab/><text:tab/>After</text:span><text:s text:c="2"/>End<text:tab/>', {
    textStyles: '<style:style style:name="T" style:family="text"><style:text-properties fo:font-weight="bold" fo:font-style="italic" fo:color="#0000ff"/></style:style>'});
  const [block] = odtPdfBlocks(parts["content.xml"], new Map(Object.entries(parts)));
  assert.equal(block!.text, "\tBefore\t\tAfter  End\t");
  const page = convert(parts), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeAfter  End");
  assert.ok(Math.abs(glyphs[0]!.matrix[4] - 128.8) < 0.0001);
  assert.ok(Math.abs(glyphs[6]!.matrix[4] - 242.2) < 0.0001);
  assert.equal(glyphs[6]!.fontName.split("+").at(-1), "LiberationSans-BoldItalic");
  assert.deepEqual(glyphs[6]!.color, {r: 0, g: 0, b: 1});
  assert.equal(glyphs[13]!.fontName.split("+").at(-1), "LiberationSans");
  assert.deepEqual(glyphs[13]!.color, {r: 0, g: 0, b: 0});
});

it("sync ODT restarts tab positions after an explicit line break", () => {
  const page = convert(document('Before<text:tab/>After<text:line-break/>Next<text:tab/>End'));
  const glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeAfterNextEnd");
  for (const index of [6, 15]) assert.ok(Math.abs(glyphs[index]!.matrix[4] - 128.8) < 0.0001);
  assert.ok(Math.abs(glyphs[6]!.matrix[5] - glyphs[15]!.matrix[5] - 13.8) < 0.0001);
});

for (const [name, options, message] of [
  ["zero distance", {defaults: 'style:tab-stop-distance="0pt"'}, "Invalid ODT tab distance"],
  ["sub-twip distance", {defaults: 'style:tab-stop-distance="0.01pt"'}, "Invalid ODT tab distance"],
  ["too many stops", {parent: `<style:paragraph-properties><style:tab-stops>${'<style:tab-stop style:position="90pt"/>'.repeat(65)}</style:tab-stops></style:paragraph-properties>`}, "more than 64 stops"]
] as const) it(`sync ODT rejects ${name} before replacing output`, () => {
  const input = createStoredZipArchive(document('Before<text:tab/>After', options)), original = input.slice(), previous = encode("previous PDF");
  const files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes(message), result.stderr);
  assert.deepEqual([...files], [["/input.odt", original], ["/input.pdf", previous]]);
});
