import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";
import { odtPdfBlocks } from "./odt-blocks.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(body: string, {styles = "", next = "", height = 792, font = "", spacing = ""} = {}) {
  return {
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:paragraph-properties ${spacing}/><style:text-properties fo:font-family="Arial" fo:font-size="12pt" ${font}/></style:style>${styles}</office:automatic-styles><office:body><office:text><text:p text:style-name="P">${body}</text:p>${next ? `<text:p text:style-name="P">${next}</text:p>` : ""}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:automatic-styles><style:page-layout style:name="PM"><style:page-layout-properties fo:page-width="612pt" fo:page-height="${height}pt" fo:margin="72pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="PM"/></office:master-styles></office:document-styles>`)
  };
}
function convert(parts: ReturnType<typeof document>) {
  const input = createStoredZipArchive(parts), original = input.slice();
  const files = new Map([["/input.odt", input], ["/input.pdf", encode("previous PDF")]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
  assert.deepEqual(files.get("/input.odt"), original);
  return PdfDocument.load(files.get("/input.pdf")!);
}

// Recorded actual Matbee 2.7.2 WASM / LibreOfficeDev 24.8.8.0.0 glyph origins.
// The retained command matches all three controls. No live renderer is used.
for (const [name, breaks, afterX, afterY] of [["plain", 0, 107.428, 83.25], ["one", 1, 72.1, 97.05], ["two", 2, 72.1, 110.85]] as const)
it(`sync ODT matches recorded ${name} explicit line-break origins`, () => {
  const pdf = convert(document(`Before${"<text:line-break/>".repeat(breaks)}After`));
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeAfter");
  assert.ok(glyphs.every(g => g.fontName.split("+").at(-1) === "LiberationSans" && g.fontSize === 12));
  for (const [index, x, y] of [[0, 72.1, 83.25], [6, afterX, afterY]]) {
    assert.ok(Math.abs(glyphs[index!]!.matrix[4] - x!) < 0.0001);
    assert.ok(Math.abs(page.height - glyphs[index!]!.matrix[5] - y!) < 0.0001);
  }
});

// Recorded with the same actual WASM build: a nested 24pt break does not
// enlarge a populated 12pt line, but still owns a leading blank line's metrics.
for (const [name, before, origins] of [
  ["middle", "Before", [[0, 83.25], [6, 97.05]]],
  ["leading", "", [[0, 110.85]]]
] as const) it(`sync ODT matches recorded styled ${name} break origins`, () => {
  const pdf = convert(document(`<text:span text:style-name="Text">${before}<text:span text:style-name="Break"><text:line-break/></text:span>After</text:span>`, {
    styles: '<style:style style:name="Text" style:family="text"><style:text-properties fo:font-family="Arial" fo:font-size="12pt"/></style:style><style:style style:name="Break" style:family="text"><style:text-properties fo:font-size="24pt"/></style:style>'
  }));
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), before + "After");
  assert.ok(glyphs.every(g => g.fontName.split("+").at(-1) === "LiberationSans" && g.fontSize === 12));
  for (const [index, y] of origins) {
    assert.ok(Math.abs(glyphs[index]!.matrix[4] - 72.1) < 0.0001);
    assert.ok(Math.abs(page.height - glyphs[index]!.matrix[5] - y) < 0.0001, `${page.height - glyphs[index]!.matrix[5]} != ${y}`);
  }
});

// Edge controls use the recorded 13.8pt Arial line advance; they are layout
// regressions, not additional claims of independently recorded WASM samples.
for (const [name, body, visibleY, nextY] of [
  ["leading", "<text:line-break/>After", 97.05, 110.85],
  ["two leading", "<text:line-break/><text:line-break/>After", 110.85, 124.65],
  ["trailing", "Before<text:line-break/>", 83.25, 110.85],
  ["two trailing", "Before<text:line-break/><text:line-break/>", 83.25, 124.65],
  ["break only", "<text:line-break/>", undefined, 110.85],
  ["two breaks only", "<text:line-break/><text:line-break/>", undefined, 124.65]
] as const) it(`sync ODT preserves ${name} line boxes and paragraph metrics`, () => {
  const pdf = convert(document(body, {next: "Next", font: 'fo:font-style="italic" fo:color="#0000ff"'}));
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  if (visibleY !== undefined) assert.ok(Math.abs(page.height - glyphs[0]!.matrix[5] - visibleY) < 0.0001);
  const next = glyphs.find(g => g.unicode === "N")!;
  assert.ok(Math.abs(page.height - next.matrix[5] - nextY) < 0.0001, `${page.height - next.matrix[5]}`);
  assert.ok(glyphs.every(g => g.fontName.split("+").at(-1) === "LiberationSans-Italic" && g.fontSize === 12));
  assert.ok(glyphs.every(g => g.color.b === 1 && g.color.r === 0 && g.color.g === 0));
});

it("sync ODT keeps scoped break metrics, continuation styles and paragraph gaps", () => {
  const parts = document('Before<text:span text:style-name="T"><text:line-break/><text:line-break/>After</text:span>End', {
    styles: '<style:style style:name="T" style:family="text"><style:text-properties fo:font-size="24pt" fo:font-weight="bold" fo:color="#0000ff"/></style:style>',
    next: "Next", spacing: 'fo:margin-top="6pt" fo:margin-bottom="12pt"'
  });
  const pdf = convert(parts), page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeAfterEndNext");
  const before = glyphs[0]!, after = glyphs[6]!, end = glyphs[11]!, next = glyphs[14]!;
  assert.equal(after.fontSize, 24);
  assert.equal(after.fontName.split("+").at(-1), "LiberationSans-Bold");
  assert.deepEqual(after.color, {r: 0, g: 0, b: 1});
  assert.equal(end.fontSize, 12);
  assert.equal(end.fontName.split("+").at(-1), "LiberationSans");
  // 12pt text line + 24pt blank line + the 12pt-to-24pt ascent difference.
  assert.ok(Math.abs(before.matrix[5] - after.matrix[5] - (13.8 + 27.6 + 11.3)) < 0.0001);
  assert.ok(Math.abs(after.matrix[5] - next.matrix[5] - 34.3) < 0.0001, `${[before, after, end, next].map(g => page.height - g.matrix[5])}`);
});

it("sync ODT paginates blank hard-break lines without inventing paragraphs", () => {
  const pdf = convert(document(`Before${"<text:line-break/>".repeat(8)}After`, {height: 240}));
  assert.equal(pdf.pageCount, 2);
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "Before");
  const page = pdf.getPage(1), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "After");
  assert.ok(Math.abs(page.height - glyphs[0]!.matrix[5] - 110.85) < 0.0001, `${page.height - glyphs[0]!.matrix[5]}`);
});

it("sync ODT keeps ordinary XML LF and explicit tabs distinct from hard breaks", () => {
  const parts = document("Before\nAfter<text:tab/>");
  const blocks = odtPdfBlocks(parts["content.xml"], new Map(Object.entries(parts)));
  assert.equal(blocks[0]!.text, "Before\nAfter\t");
  assert.ok(blocks[0]!.styles?.every(style => !style.hardBreak));
});

for (const body of ["Before<text:s text:c=\"3\"/><text:line-break/>After", "Before<text:line-break/><text:s text:c=\"3\"/>After"]) it("sync ODT preserves counted blanks beside an explicit break", () => {
  const page = convert(document(body)).getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "Before   After");
  const after = glyphs.find(g => g.unicode === "A")!;
  assert.ok(Math.abs(page.height - after.matrix[5] - 97.05) < 0.0001);
  assert.ok(Math.abs(after.matrix[4] - (body.startsWith("Before<text:s") ? 72.1 : 82.072)) < 0.0001);
});

it("sync ODT uses counted-space line metrics before a larger styled break", () => {
  const pdf = convert(document('Before<text:line-break/><text:s text:c="3"/><text:span text:style-name="Break"><text:line-break/></text:span>After', {
    styles: '<style:style style:name="Break" style:family="text"><style:text-properties fo:font-size="24pt"/></style:style>'
  }));
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  assert.equal(glyphs.map(g => g.unicode).join(""), "Before   After");
  for (const [index, y] of [[0, 83.25], [6, 97.05], [9, 110.85]]) {
    assert.ok(Math.abs(page.height - glyphs[index!]!.matrix[5] - y!) < 0.0001);
  }
});

it("sync ODT rejects an oversized break font before replacing output", () => {
  const parts = document('<text:span text:style-name="Huge"><text:line-break/></text:span>', {
    styles: '<style:style style:name="Huge" style:family="text"><style:text-properties fo:font-size="1000pt"/></style:style>'
  });
  const input = createStoredZipArchive(parts), original = input.slice(), previous = encode("previous PDF");
  const files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("taller than the text column"));
  assert.deepEqual([...files], [["/input.odt", original], ["/input.pdf", previous]]);
});
