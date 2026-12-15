import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {docxBidiText} from "./docx-bidi.js";
import {drawDocxBidiLine} from "./docx-bidi-pdf.js";
import type {DocBlock} from "./html.js";

type Style = NonNullable<DocBlock["styles"]>[number] & {length: number};
const encode = (text: string) => new TextEncoder().encode(text);

for (const direction of ["ltr", "rtl"] as const)
for (const [text, paintedText] of [
  ["مرحبا بالعالم", "ابحرم ملاعلاب"],
  ["Arabic: مرحبا بالعالم", "Arabic: ابحرم ملاعلاب"]
] as const) test(`Arabic visual paint preserves readable source ownership (${direction}, ${text})`, () => {
  // PDFium extracts both source strings exactly from the recorded LibreOffice
  // WASM 2.7.2 controls. Each ordinary Arabic font run paints visually; the
  // surrounding runs, logical text and annotation anchors keep their ownership.
  const paragraph = docxBidiText<Style>(text, [], false, new AbortController().signal, direction)!;
  const line = paragraph.line(0, encode(text).length);
  assert.equal(line.glyphs.map(glyph => glyph.unicode).join(""), text);
  assert.deepEqual(line.glyphs.map(glyph => glyph.index), Array.from({length: text.length}, (_, i) => i));
  const layout = () => ({width: line.width, glyphs: line.glyphs.map(g => [g.index, g.x, g.y, g.advance]),
    anchors: Array.from({length: encode(text).length + 1}, (_, i) => line.anchor(i))});
  const before = layout(), pdf = PdfDocument.create(), shared = pdf.addPage(), body = pdf.addPage(), previousBody = pdf.addPage();
  drawDocxBidiLine(pdf, shared, line, 72, 700, 11);
  drawDocxBidiLine(pdf, body, line, 72, 700, 11, 0, true);
  const sourceGlyphs = line.glyphs.map(glyph => {const copy = {...glyph}; delete copy.paintIndex; return copy;});
  drawDocxBidiLine(pdf, previousBody, {...line, glyphs: sourceGlyphs}, 72, 700, 11, 0, true);
  const previous = previousBody.evaluateDisplayList().glyphs;
  const logical = shared.evaluateDisplayList().glyphs, painted = body.evaluateDisplayList().glyphs;
  assert.equal(logical.map(glyph => glyph.unicode).join(""), text, "shared hosts retain logical display-list order");
  assert.equal(painted.map(glyph => glyph.unicode).join(""), paintedText);
  assert.equal(painted.length, logical.length);
  for (const glyph of painted) {
    const original = previous.find(candidate => candidate.matrix[4] === glyph.matrix[4]);
    assert.ok(original, "paint index changes neither glyph coordinates nor the body origin adjustment");
    assert.equal(glyph.unicode, original.unicode);
    assert.equal(glyph.fontName, original.fontName);
    assert.equal(glyph.fontSize, original.fontSize);
    assert.deepEqual(glyph.outline, original.outline);
    assert.deepEqual(glyph.color, original.color);
    assert.equal(glyph.advanceWidth, original.advanceWidth);
    assert.equal(glyph.actualText, undefined, "visual painting needs no redundant extraction wrapper");
  }
  assert.deepEqual(layout(), before, "painting does not mutate logical widths, glyphs or anchors");
  assert.deepEqual(paragraph.line(0, encode(text).length).glyphs, line.glyphs);
});

for (const text of ["ABC", "אבג", "بَتُ", "سلام", "بب\tبب"])
test(`visual paint indices exclude other scripts, marks, ligatures and tabs: ${text}`, () => {
  const line = docxBidiText(text, [], false, new AbortController().signal, "rtl")!.line(0, encode(text).length);
  assert.equal(line.glyphs.map(glyph => glyph.unicode).join(""), text);
  assert.ok(line.glyphs.every(glyph => glyph.paintIndex === undefined));
});

for (const properties of [{rotation: true}, {characterSpacing: -1}, {horizontalScale: 80}, {italicCs: true}, {autoKerning: true}])
test(`visual paint indices exclude transformed Arabic: ${JSON.stringify(properties)}`, () => {
  const text = "ببب", length = encode(text).length;
  const line = docxBidiText(text, [{start: 0, length, bold: false, italic: false, ...properties}], false, new AbortController().signal)!.line(0, length);
  assert.equal(line.glyphs.map(glyph => glyph.unicode).join(""), text);
  assert.ok(line.glyphs.every(glyph => glyph.paintIndex === undefined));
});
