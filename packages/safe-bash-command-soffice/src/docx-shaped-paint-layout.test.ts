import assert from "node:assert/strict";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {RetainedPdf} from "./retained-pdf-storage.js";
import {PdfDocument} from "@poe-code/pdf-ast";
import {docxBidiText} from "./docx-bidi.js";
import {drawDocxBidiLine} from "./docx-bidi-pdf.js";
import type {DocBlock} from "./html.js";
import reference from "./fixtures/docx-shaped-paint/reference.json" with {type: "json"};

type Style = NonNullable<DocBlock["styles"]>[number] & {length: number};
const encode = (text: string) => new TextEncoder().encode(text);
for (const sample of reference) it(`retains shaped layout and shared-host paint: ${sample.size} ${sample.kern} ${sample.tab} ${sample.text}`, () => {
  const text = "א" + (sample.tab ? "\t" : "") + sample.text, length = encode(text).length;
  const paragraph = docxBidiText<Style>(text, [{start: 0, end: text.length, length, bold: false, italic: false, size: sample.size, sizeCs: sample.size,
    fontFamily: "Arial", fontFamilyCs: "DejaVu Sans", autoKerning: !!sample.kern}], false, new AbortController().signal)!;
  const tabs = sample.tab ? new Map([[2, 120]]) : undefined;
  const line = paragraph.line(0, length, 432, tabs);
  const layout = () => ({width: line.width, widths: Array.from({length}, (_, i) => paragraph.widthAt(i)),
    glyphs: line.glyphs.map(g => [g.x, g.y, g.advance, g.bidiOriginOffset]), anchors: Array.from({length: length + 1}, (_, i) => line.anchor(i))});
  assert.deepEqual(layout(), sample.layout, "fitting widths, advances, origins and anchors match the pre-change measurements");
  assert.deepEqual(paragraph.line(0, length, line.width, tabs).glyphs, line.glyphs, "fitting at the exact width keeps every glyph");
  const pdf = PdfDocument.create(), shared = pdf.addPage(), body = pdf.addPage();
  drawDocxBidiLine(pdf, shared, line, 72, 700, sample.size);
  drawDocxBidiLine(pdf, body, line, 72, 700, sample.size, 0, true);
  const unadjusted = shared.evaluateDisplayList().glyphs, adjusted = body.evaluateDisplayList().glyphs;
  for (const [i, glyph] of unadjusted.entries()) {
    assert.ok(Math.abs(glyph.matrix[4] - 72 - sample.layout.glyphs[i]![0]!) < 0.000001, "non-DOCX hosts keep their existing X");
    assert.ok(Math.abs(glyph.advanceWidth - adjusted[i]!.advanceWidth) < 0.000001);
    assert.equal(glyph.baselineY, adjusted[i]!.baselineY);
  }
  assert.deepEqual(layout(), sample.layout, "neither painter mutates layout");
  assert.deepEqual(paragraph.line(0, length, 432, tabs).glyphs, line.glyphs);
});

for (const [name, text, properties] of [
  ["positioned mark", "א\tA\u0308\u0301V", {}],
  ["composed mark", "א\tA\u0308V", {}],
  ["Arabic mark", "بَتُ\tAVAV", {}],
  ["ligature", "لا\tAVAV", {}],
  ["Latin ligature", "א\tffi", {fontFamily: "DejaVu Sans"}],
  ["tracking", "א\tAVAV", {characterSpacing: 1}],
  ["horizontal scale", "א\tAVAV", {horizontalScale: 80}],
  ["rotation", "א\tAVAV", {rotation: true}],
  ["synthetic italic", "بب\tAVAV", {italicCs: true}],
  ["small caps", "א\tAvav", {smallCaps: true}],
  ["superscript", "א\tAVAV", {verticalAlign: "superscript"}],
  ["ordinary Latin", "AVAV", {}]
] as const) it(`keeps unqualified shaped portions on their previous path: ${name}`, () => {
  const length = encode(text).length;
  const line = docxBidiText<Style>(text, [{start: 0, end: text.length, length, bold: false, italic: false, size: 11, sizeCs: 11,
    fontFamily: "Arial", fontFamilyCs: "DejaVu Sans", autoKerning: true, ...properties}], false, new AbortController().signal)!.line(0, length, 432, new Map([[encode(text.slice(0, text.indexOf("\t"))).length, 120]]));
  // Latin neighbors can qualify independently of an RTL cluster; the cluster
  // itself keeps its offsets, source ownership and extraction wrapper.
  const excluded = name === "Arabic mark" || name === "ligature" || name === "synthetic italic" ? line.glyphs.filter(g => g.index < text.indexOf("\t")) : line.glyphs;
  assert.ok(excluded.length);
  assert.ok(excluded.every(glyph => glyph.bodyPaintOffset === undefined));
  if (name === "ligature" || name === "Latin ligature") assert.ok(excluded.some(glyph => glyph.unicode.length > 1));
  if (name === "Arabic mark") assert.ok(excluded.some(glyph => glyph.cluster));
});

for (const property of [{fontFamily: "Times New Roman"}, {bold: true}, {color: "FF0000"}] as const)
it(`preserves unqualified font/style transitions: ${JSON.stringify(property)}`, () => {
  const text = "אAVAV", length = encode(text).length;
  const style: Style = {start: 0, end: 3, length: 4, bold: false, italic: false, size: 11, sizeCs: 11, fontFamily: "Arial", fontFamilyCs: "DejaVu Sans", autoKerning: true};
  const line = docxBidiText<Style>(text, [style, {...style, start: 4, end: 5, length: length - 4, ...property}], false, new AbortController().signal)!.line(0, length);
  assert.ok(line.glyphs.every(glyph => glyph.bodyPaintOffset === undefined));
  assert.equal(line.glyphs.map(glyph => glyph.unicode).join(""), text);
  if ("fontFamily" in property) assert.notEqual(line.glyphs[1]!.font, line.glyphs[3]!.font);
});

it("keeps shaping bounded and cancellable with tabs and automatic kerning", () => {
  const style = {start: 0, length: 65537, bold: false, italic: false, autoKerning: true};
  assert.throws(() => docxBidiText("א\t" + "A".repeat(65535), [style], false, new AbortController().signal), /paragraph working limit/);
  assert.throws(() => docxBidiText("א\tAVAV", Array.from({length: 65537}, () => style), false, new AbortController().signal), /style working limit/);
  assert.throws(() => docxBidiText("א\tAVAV", [style], false, AbortSignal.abort()), {name: "AbortError"});
  const controller = new AbortController(), paragraph = docxBidiText("א\tAVAV", [style], false, controller.signal)!;
  controller.abort();
  assert.throws(() => paragraph.line(0, 7, 432, new Map([[2, 120]])), {name: "AbortError"});
});

it("retained shared hosts keep layout X until the DOCX painter opts in", async () => {
  const text = "א\tAVAV", length = encode(text).length;
  const line = docxBidiText(text, [{start: 0, length, bold: false, italic: false, size: 11, sizeCs: 11,
    fontFamily: "Arial", fontFamilyCs: "DejaVu Sans", autoKerning: true}], false, new AbortController().signal)!.line(0, length, 432, new Map([[2, 120]]));
  const fs = createMemoryFuseFileSystem(), context = {fs, cwd: "/", env: {}, signal: new AbortController().signal};
  const storage = new PagedStorage(context), pdf = new RetainedPdf(storage, context);
  try {
    await pdf.shapedLine(line, 72, 700);
    await pdf.finishPage();
    await pdf.shapedLine(line, 72, 700, 0, true);
    await pdf.finishPage();
    const output = await pdf.save({creator: "test"}), chunks: Uint8Array[] = [];
    for await (const bytes of output.read()) chunks.push(bytes);
    const document = PdfDocument.load(Buffer.concat(chunks));
    const shared = document.getPage(0).evaluateDisplayList().glyphs, body = document.getPage(1).evaluateDisplayList().glyphs;
    for (const [i, glyph] of shared.entries()) {
      assert.ok(Math.abs(glyph.matrix[4] - 72 - line.glyphs[i]!.x) < 0.000001);
      const correction = (line.glyphs[i]!.bidiOriginOffset ?? 0) + (line.glyphs[i]!.bodyPaintOffset ?? 0);
      assert.ok(Math.abs(body[i]!.matrix[4] - glyph.matrix[4] - correction) < 0.000001);
    }
  } finally {await storage.close(); await fs.destroy();}
});

it("retains the synchronous ordinary-Latin painter on a Latin-only continuation", () => {
  const text = "א\tAVAV", length = encode(text).length;
  const paragraph = docxBidiText<Style>(text, [{start: 0, end: text.length, length, bold: false, italic: false, size: 11, sizeCs: 11,
    fontFamily: "Arial", fontFamilyCs: "DejaVu Sans", autoKerning: true}], false, new AbortController().signal)!;
  const line = paragraph.line(3, length);
  assert.ok(line.glyphs.some(glyph => glyph.bodyPaintOffset));
  const pdf = PdfDocument.create(), page = pdf.addPage(), control = pdf.addPage();
  drawDocxBidiLine(pdf, page, line, 72, 700, 11, 0.1, true);
  const glyphs = line.glyphs.map(glyph => {const copy = {...glyph}; delete copy.bodyPaintOffset; return copy;});
  drawDocxBidiLine(pdf, control, {...line, glyphs}, 72, 700, 11, 0.1, true);
  assert.deepEqual(page.evaluateDisplayList().glyphs.map(glyph => glyph.matrix), control.evaluateDisplayList().glyphs.map(glyph => glyph.matrix), "existing ordinary-Latin quantization applies once");
});
