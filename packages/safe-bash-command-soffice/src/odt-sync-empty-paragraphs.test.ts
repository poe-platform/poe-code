import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";
import { odtPdfBlocks } from "./odt-blocks.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const font = 'fo:font-family="Arial" fo:font-size="12pt" fo:font-weight="normal" style:letter-kerning="false"';
const paragraph = (body: string, style = "P") => `<text:p text:style-name="${style}">${body}</text:p>`;
const before = paragraph('<text:span text:style-name="T">Before</text:span>');
const after = paragraph('<text:span text:style-name="T">After</text:span>');
function document(body: string, {styles = "", defaults = "", height = 792} = {}) {
  return {
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/><style:text-properties ${font}/></style:style><style:style style:name="T" style:family="text"><style:text-properties ${font}/></style:style>${styles}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${defaults}</office:styles><office:automatic-styles><style:page-layout style:name="PM"><style:page-layout-properties fo:page-width="612pt" fo:page-height="${height}pt" fo:margin="72pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="PM"/></office:master-styles></office:document-styles>`)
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

// Recorded actual Matbee 2.7.2 WASM / LibreOfficeDev 24.8.8.0.0.
// Retained command exports matched all six inputs. Coordinates are PDF points
// from the page top; these tests need no live reference renderer.
for (const [name, body, beforeY, afterY] of [
  ["plain", before + after, 83.25, 97.05],
  ["one empty", before + paragraph("") + after, 83.25, 110.85],
  ["two empty", before + paragraph("").repeat(2) + after, 83.25, 124.65],
  ["leading empty", paragraph("") + before + after, 97.05, 110.85],
  ["empty inline span", paragraph('<text:span text:style-name="T">Before</text:span><text:span text:style-name="T"/>') + after, 83.25, 97.05],
  ["24pt empty", before + paragraph("", "Large") + after, 83.25, 124.65]
] as const) it(`sync ODT matches recorded ${name} paragraph geometry`, () => {
  const pdf = convert(document(body, {styles: '<style:style style:name="Large" style:family="paragraph" style:parent-style-name="P"><style:text-properties fo:font-size="24pt"/></style:style>'}));
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeAfter");
  const x = [72.1, 80.092, 86.764, 90.088, 96.76, 100.756, 72.1, 80.092, 83.416, 86.74, 93.412];
  for (const [index, glyph] of glyphs.entries()) {
    assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
    assert.equal(glyph.fontSize, 12);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    assert.ok(Math.abs(glyph.matrix[4] - x[index]!) < 0.0001);
    const y = index < 6 ? beforeY : afterY;
    assert.ok(Math.abs(page.height - glyph.matrix[5] - y) < 0.0001, `${page.height - glyph.matrix[5]} != ${y}`);
  }
});

// Derived layout controls, not additional recorded WASM samples. A visible
// probe reserves the full inherited font box; compare the surrounding text.
for (const [name, defaults, styles, blank] of [
  ["document defaults", '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Courier New" fo:font-size="24pt" fo:font-weight="bold" fo:font-style="italic"/></style:default-style>', "", (content: string) => `<text:p>${content}</text:p>`],
  ["inherited paragraph font and spacing", "", '<style:style style:name="Base" style:family="paragraph"><style:paragraph-properties fo:margin-top="6pt" fo:margin-bottom="12pt"/><style:text-properties fo:font-family="Times New Roman" fo:font-size="18pt" fo:font-weight="bold" fo:font-style="italic"/></style:style><style:style style:name="Child" style:family="paragraph" style:parent-style-name="Base"/>', (content: string) => paragraph(content, "Child")],
  ["heading with inherited font", "", '<style:style style:name="Child" style:family="paragraph" style:parent-style-name="P"/>', (content: string) => `<text:h text:style-name="Child">${content}</text:h>`]
] as const) for (const count of [1, 6]) it(`sync ODT preserves ${name} through ${count} empty paragraphs`, () => {
  const options = {styles, defaults, height: count === 1 ? 792 : 240};
  const empty = convert(document(before + blank("").repeat(count) + after, options));
  const control = convert(document(before + blank("#").repeat(count) + after, options));
  assert.equal(empty.pageCount, control.pageCount);
  if (count > 1) assert.ok(empty.pageCount > 1);
  for (let at = 0; at < empty.pageCount; at++) {
    const visible = (pdf: PdfDocument) => pdf.getPage(at).evaluateDisplayList().glyphs.filter(g => g.unicode !== "#")
      .map(({unicode, matrix, fontSize, fontName}) => ({unicode, matrix, fontSize, fontName}));
    assert.deepEqual(visible(empty), visible(control));
  }
});

it("sync ODT reserves the empty paragraph's descent at the page boundary", () => {
  const pdf = convert(document(before + paragraph("") + after, {height: 170}));
  assert.equal(pdf.pageCount, 3);
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "Before");
  assert.equal(pdf.getPage(1).evaluateDisplayList().glyphs.length, 0);
  assert.equal(pdf.getPage(2).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "After");
});

it("sync ODT emits one empty paragraph without inventing text or inline style runs", () => {
  const parts = document(paragraph('<text:span text:style-name="Large"/>'), {styles: '<style:style style:name="Large" style:family="text"><style:text-properties fo:font-size="24pt"/></style:style>'});
  const blocks = odtPdfBlocks(parts["content.xml"], new Map(Object.entries(parts)));
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]!.text, "");
  assert.deepEqual(blocks[0]!.styles, []);
  assert.deepEqual(blocks[0]!.paragraphFont, {size: 12, fontFamily: "Arial", bold: false, italic: false});
  assert.equal(convert(parts).getPage(0).evaluateDisplayList().glyphs.length, 0);
});

it("sync ODT rejects an oversized empty paragraph atomically", () => {
  const input = createStoredZipArchive(document(before + paragraph("", "Huge") + after, {styles: '<style:style style:name="Huge" style:family="paragraph" style:parent-style-name="P"><style:text-properties fo:font-size="1000pt"/></style:style>'}));
  const original = input.slice(), previous = encode("previous PDF"), files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("taller than the text column"), result.stderr);
  assert.deepEqual([...files], [["/input.odt", original], ["/input.pdf", previous]]);
});

it("sync ODT does not add empty paragraphs around image fragments", () => {
  const frame = '<draw:frame xmlns:draw="draw" xmlns:svg="svg" xmlns:xlink="xlink" text:anchor-type="as-char" svg:width="12pt" svg:height="12pt"><draw:image xlink:href="image.png"/></draw:frame>';
  const parts = document(before + paragraph(frame) + after);
  const resources = new Map(Object.entries(parts));
  resources.set("image.png", Uint8Array.of(1));
  const blocks = odtPdfBlocks(parts["content.xml"], resources);
  assert.deepEqual(blocks.map(block => block.kind), ["paragraph", "image", "paragraph"]);
  assert.deepEqual(blocks.filter(block => block.kind === "paragraph").map(block => block.text), ["Before", "After"]);
});
