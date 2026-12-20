import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";
import { odtPdfBlocks } from "./odt-blocks.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(body: string, styles = "", presentation = false, pageHeight = 792) {
  const kind = presentation ? "presentation" : "text";
  const paragraph = `<text:p text:style-name="P">${body}</text:p>`;
  return {
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/><style:text-properties fo:font-family="Arial" fo:font-size="12pt" fo:font-weight="normal" style:letter-kerning="false"/></style:style>${styles}</office:automatic-styles><office:body><office:${kind}>${presentation ? `<page>${paragraph}</page>` : paragraph}</office:${kind}></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:automatic-styles><style:page-layout style:name="PM"><style:page-layout-properties fo:page-width="612pt" fo:page-height="${pageHeight}pt" fo:margin="72pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="PM"/></office:master-styles></office:document-styles>`)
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

// Actual Matbee 2.7.2 WASM / LibreOfficeDev 24.8.8.0.0: Arial 12pt,
// 72pt margins. Recorded glyph origins include every authored ASCII space.
// Retained command controls matched all six records before this change.
const recorded = [
  {"name": "plain", "body": "BeforeAfter", "text": "BeforeAfter", "x": [72.1, 80.092, 86.764, 90.088, 96.76, 100.756, 107.428, 115.42, 118.744, 122.068, 128.74]},
  {"name": "middle-one", "body": "Before<text:s/>After", "text": "Before After", "x": [72.1, 80.092, 86.764, 90.088, 96.76, 100.756, 107.428, 110.752, 118.744, 122.068, 125.392, 132.064]},
  {"name": "middle-three", "body": "Before<text:s text:c=\"3\"/>After", "text": "Before   After", "x": [72.1, 80.092, 86.764, 90.088, 96.76, 100.756, 107.428, 110.752, 114.076, 117.4, 125.392, 128.716, 132.04, 138.712]},
  {"name": "leading-three", "body": "<text:s text:c=\"3\"/>BeforeAfter", "text": "   BeforeAfter", "x": [72.1, 75.424, 78.748, 82.072, 90.064, 96.736, 100.06, 106.732, 110.728, 117.4, 125.392, 128.716, 132.04, 138.712]},
  {"name": "trailing-three", "body": "BeforeAfter<text:s text:c=\"3\"/>", "text": "BeforeAfter   ", "x": [72.1, 80.092, 86.764, 90.088, 96.76, 100.756, 107.428, 115.42, 118.744, 122.068, 128.74, 132.736, 136.06, 139.384]},
  {"name": "consecutive", "body": "Before<text:s/><text:s/>After", "text": "Before  After", "x": [72.1, 80.092, 86.764, 90.088, 96.76, 100.756, 107.428, 110.752, 114.076, 122.068, 125.392, 128.716, 135.388]}
];
for (const sample of recorded) it(`sync ODT retains recorded ${sample.name} counted-space glyphs and advances`, () => {
  const page = convert(document(sample.body)), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), sample.text);
  for (const [index, glyph] of glyphs.entries()) {
    assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
    assert.equal(glyph.fontSize, 12);
    assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.0001, `glyph ${index}: ${glyph.matrix[4]}`);
    assert.ok(Math.abs(page.height - glyph.matrix[5] - 83.25) < 0.0001);
    if (glyph.unicode === " ") assert.ok(Math.abs(glyph.advanceWidth - 3.324) < 0.0001);
  }
});

// Compact records from the same actual WASM build: the 24pt blank span
// raises all glyphs to 94.55pt from the page top, including terminal blanks.
for (const [name, body, fontSize, baseline] of [
  ["trailing-large", 'Before<text:span text:style-name="Blank"><text:s text:c="3"/></text:span>', 24, 94.55],
  ["leading-large", '<text:span text:style-name="Blank"><text:s text:c="3"/></text:span>After', 24, 94.55],
  ["middle-large", 'Before<text:span text:style-name="Blank"><text:s text:c="3"/></text:span>After', 24, 94.55],
  ["trailing-equal", 'Before<text:span text:style-name="Blank"><text:s text:c="3"/></text:span>', 12, 83.25],
  ["trailing-small", 'Before<text:span text:style-name="Blank"><text:s text:c="3"/></text:span>', 8, 83.25],
  ["blank-only", '<text:s text:c="3"/>', 12, 83.25],
] as const) it(`sync ODT measures ${name} counted-space height`, () => {
  const page = convert(document(body, `<style:style style:name="Blank" style:family="text"><style:text-properties fo:font-size="${fontSize}pt" fo:color="#0000ff"/></style:style>`));
  const glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.filter(g => g.unicode === " ").length, 3);
  for (const glyph of glyphs) {
    const styled = glyph.unicode === " " && name !== "blank-only";
    assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
    assert.equal(glyph.fontSize, styled ? fontSize : 12);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: styled ? 1 : 0});
    assert.ok(Math.abs(page.height - glyph.matrix[5] - baseline) < 0.0001,
      `baseline ${page.height - glyph.matrix[5]}, expected ${baseline}`);
  }
});

for (const repeats of [1, 25]) it(`sync ODT measures final counted spans after ${repeats} normalized source gaps`, () => {
  const page = convert(document('Before     '.repeat(repeats) + 'After<text:s/><text:span text:style-name="Large"><text:s/></text:span><text:s/>',
    '<style:style style:name="Large" style:family="text"><style:text-properties fo:font-size="24pt"/></style:style>'));
  const glyphs = page.evaluateDisplayList().glyphs;
  const baselines = [...new Set(glyphs.map(g => page.height - g.matrix[5]))];
  if (repeats === 1) assert.equal(glyphs.map(g => g.unicode).join(""), "Before After   ");
  else assert.ok(baselines.length > 1);
  assert.deepEqual(glyphs.slice(-3).map(g => g.fontSize), [12, 24, 12]);
  for (const [index, baseline] of baselines.entries()) {
    const expected = 83.25 + 13.8 * index + (index === baselines.length - 1 ? 11.3 : 0);
    assert.ok(Math.abs(baseline - expected) < 0.0001, `baseline ${baseline}, expected ${expected}`);
  }
});

for (const pageHeight of [792, 240]) it(`sync ODT reserves counted blank height for following paragraphs on a ${pageHeight}pt page`, () => {
  const parts = document('Before<text:span text:style-name="Large"><text:s text:c="3"/></text:span></text:p><text:p text:style-name="P">After' + (pageHeight === 240 ? '</text:p><text:p text:style-name="P">After'.repeat(4) : ""),
    '<style:style style:name="Large" style:family="text"><style:text-properties fo:font-size="24pt"/></style:style>', false, pageHeight);
  const input = createStoredZipArchive(parts), files = new Map([["/input.odt", input]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, pageHeight === 240 ? 2 : 1);
  const page = pdf.getPage(pdf.pageCount - 1), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.slice(-5).map(g => g.unicode).join(""), "After");
  for (const glyph of glyphs.slice(-5)) assert.ok(Math.abs(page.height - glyph.matrix[5] - (pageHeight === 240 ? 83.25 : 110.85)) < 0.0001);
});

it("sync ODT keeps scoped counted-space style ranges through normalized raw edges", () => {
  const parts = document('  <text:span text:style-name="Blue"><text:s text:c="3"/>B<text:span text:style-name="Reset"><text:s/>I</text:span><text:s/>E<text:s text:c="3"/></text:span>  ',
    '<style:style style:name="Blue" style:family="text"><style:text-properties fo:color="#0000ff" fo:font-weight="bold" fo:font-size="18pt"/></style:style><style:style style:name="Reset" style:family="text"><style:text-properties fo:color="#000000" fo:font-weight="normal" fo:font-size="12pt"/></style:style>');
  const blocks = odtPdfBlocks(parts["content.xml"], new Map(Object.entries(parts)));
  assert.equal(blocks[0]!.text, "   B I E    ");
  assert.ok(blocks[0]!.styles!.every(style => style.start >= 0 && style.end <= blocks[0]!.text!.length));
  const glyphs = convert(parts).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "   B I E    ");
  for (const [index, glyph] of glyphs.entries()) {
    const reset = index === 4 || index === 5 || index === glyphs.length - 1;
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: reset ? 0 : 1});
    assert.equal(glyph.fontName.split("+").at(-1), reset ? "LiberationSans" : "LiberationSans-Bold");
    assert.equal(glyph.fontSize, reset ? 12 : 18);
    if (glyphs[index + 1]?.fontSize === glyph.fontSize) assert.ok(Math.abs(glyphs[index + 1]!.matrix[4] - glyph.matrix[4] - glyph.advanceWidth) < 0.0001);
  }
});

it("sync ODT preserves counted-only paragraphs and raw whitespace normalization", () => {
  assert.equal(convert(document('<text:s text:c="3"/>')).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "   ");
  assert.equal(convert(document('  Before   After  ')).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "Before After ");
  const presentation = document('Before<text:s text:c="3"/>After', "", true);
  assert.equal(odtPdfBlocks(presentation["content.xml"], new Map(Object.entries(presentation)))[0]!.text, "BeforeAfter");
});

it("sync ODT counted spaces start the next capitalized word", () => {
  const parts = document('<text:span text:style-name="Caps">before<text:s/>after</text:span>', '<style:style style:name="Caps" style:family="text"><style:text-properties fo:text-transform="capitalize"/></style:style>');
  assert.equal(convert(parts).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "Before After");
});

it("sync ODT rejects malformed space counts atomically", () => {
  for (const count of ["0", "-1", "1.5", "NaN", "Infinity", "9007199254740992"]) {
    const input = createStoredZipArchive(document(`Before<text:s text:c="${count}"/>After`)), original = input.slice(), previous = encode("previous PDF");
    const files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
    assert.equal(result.exitCode, 1, count);
    assert.ok(result.stderr.includes("Invalid ODT space count"), result.stderr);
    assert.deepEqual([...files], [["/input.odt", original], ["/input.pdf", previous]]);
  }
});

// Recorded ODT-to-TXT WASM outputs keep Before/After and clamp each count
// to Writer's unsigned 16-bit ceiling, even when the XML is much smaller.
for (const [count, expected] of [[1, 1], [65535, 65535], [65536, 65535]] as const) {
  it(`sync ODT imports the recorded Writer space count ${count}`, () => {
    const parts = document(`Before<text:s text:c="${count}"/>After`);
    assert.ok(parts["content.xml"].length < 2048);
    const blocks = odtPdfBlocks(parts["content.xml"], new Map(Object.entries(parts)));
    assert.equal(blocks[0]!.text, "Before" + " ".repeat(expected) + "After");
    convert(parts);
  });
}

it("sync ODT bounds each counted span independently of cumulative expansion and input size", () => {
  const parts = document('Before<text:s text:c="65536"/><text:s text:c="65535"/>After');
  assert.ok(parts["content.xml"].length < 2048);
  const blocks = odtPdfBlocks(parts["content.xml"], new Map(Object.entries(parts)));
  assert.equal(blocks[0]!.text, "Before" + " ".repeat(131070) + "After");
});
