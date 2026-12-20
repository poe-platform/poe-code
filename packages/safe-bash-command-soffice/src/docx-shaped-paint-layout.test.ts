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
  const expectedLayout = {...sample.layout, glyphs: sample.layout.glyphs.map(glyph => glyph.slice(0, 3))};
  const layout = () => ({width: line.width, widths: Array.from({length}, (_, i) => paragraph.widthAt(i)),
    glyphs: line.glyphs.map(g => [g.x, g.y, g.advance]), anchors: Array.from({length: length + 1}, (_, i) => line.anchor(i))});
  assert.deepEqual(layout(), expectedLayout, "fitting widths, advances and anchors match the pre-change measurements");
  assert.ok(Math.abs(line.glyphs[0]!.bidiOriginOffset! - (sample.referenceX[0]! - 72.1)) < 0.00004);
  assert.deepEqual(line.glyphs.slice(1).map(glyph => glyph.bidiOriginOffset), sample.layout.glyphs.slice(1).map(glyph => glyph[3]));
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
  assert.deepEqual(layout(), expectedLayout, "neither painter mutates layout");
  assert.deepEqual(paragraph.line(0, length, 432, tabs).glyphs, line.glyphs);
});

for (const [name, text, properties] of [
  ["positioned mark", "א\tA\u0308\u0301V", {}],
  ["composed mark", "א\tA\u0308V", {}],
  ["Arabic mark", "بَتُ\tAVAV", {}],
  ["Hebrew mark", "אֶ\tAVAV", {}],
  ["ligature", "لا\tAVAV", {}],
  ["Latin ligature", "א\tffi", {fontFamily: "DejaVu Sans"}],
  ["tracking", "א\tAVAV", {characterSpacing: 1}],
  ["horizontal scale", "א\tAVAV", {horizontalScale: 80}],
  ["rotation", "א\tAVAV", {rotation: true}],
  ["combined", "א\tAVAV", {combine: true}],
  ["border", "א\tAVAV", {border: {color: "000000", width: 1, space: 1}}],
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
  const excluded = name === "Arabic mark" || name === "Hebrew mark" || name === "ligature" || name === "synthetic italic" ? line.glyphs.filter(g => g.index < text.indexOf("\t")) : line.glyphs;
  assert.ok(excluded.length);
  assert.ok(excluded.every(glyph => glyph.bodyPaintOffset === undefined));
  if (name === "ligature" || name === "Latin ligature") assert.ok(excluded.some(glyph => glyph.unicode.length > 1));
  if (name === "Arabic mark") assert.ok(excluded.some(glyph => glyph.cluster));
  if (!["positioned mark", "composed mark", "Latin ligature", "ordinary Latin"].includes(name))
    assert.ok(excluded.filter(glyph => glyph.index < text.indexOf("\t")).every(glyph => glyph.bidiOriginOffset === 0.1), "unqualified RTL origin stays on its previous path");
});

for (const property of [{fontFamily: "Times New Roman"}, {bold: true}, {color: "FF0000"}] as const)
it(`preserves unqualified font/style transitions: ${JSON.stringify(property)}`, () => {
  const text = "אAVAV", length = encode(text).length;
  const style: Style = {start: 0, end: 3, length: 4, bold: false, italic: false, size: 11, sizeCs: 11, fontFamily: "Arial", fontFamilyCs: "DejaVu Sans", autoKerning: true};
  const line = docxBidiText<Style>(text, [style, {...style, start: 4, end: 5, length: length - 4, ...property}], false, new AbortController().signal)!.line(0, length);
  assert.ok(line.glyphs.every(glyph => glyph.bodyPaintOffset === undefined));
  assert.equal(line.glyphs.map(glyph => glyph.unicode).join(""), text);
  assert.equal(line.glyphs[0]!.bidiOriginOffset, 0.1);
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
  const text = "אבאAVAV", length = encode(text).length;
  const line = docxBidiText(text, [{start: 0, length, bold: false, italic: false, size: 11, sizeCs: 11,
    fontFamily: "Arial", fontFamilyCs: "DejaVu Sans", autoKerning: true}], false, new AbortController().signal)!.line(0, length, 432);
  assert.ok(line.glyphs.slice(0, 2).every(glyph => glyph.bodyPaintOffset));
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

for (const [text, size, advances, origin] of [
  ["אב", 8, [5.34765625, 4.625], 0.05],
  ["אב", 11, [7.35302734375, 6.359375], 0],
  ["בב", 12, [6.9375, 6.9375], 0.1]
] as const)
for (const direction of ["ltr", "rtl"] as const)
it(`rounds the measured RTL portion without changing relative layout: ${text} ${size} ${direction}`, () => {
  const value = text + "\tAVAV", length = encode(value).length;
  const paragraph = docxBidiText<Style>(value, [{start: 0, end: value.length, length, bold: false, italic: false, size, sizeCs: size,
    fontFamily: "Arial", fontFamilyCs: "DejaVu Sans", autoKerning: true}], false, new AbortController().signal, direction)!;
  const line = paragraph.line(0, length, 432, new Map([[encode(text).length, 120]]));
  const rtl = line.glyphs.filter(glyph => glyph.index < text.length);
  assert.deepEqual(rtl.map(glyph => glyph.advance), advances);
  assert.equal(rtl[0]!.x - rtl[1]!.x, advances[1], "raw relative positions stay unquantized");
  for (const glyph of rtl) {
    assert.ok(Math.abs(glyph.bidiOriginOffset! - origin - (direction === "ltr" ? 0.1 : 0)) < 1e-12);
    if (glyph.x === 0) assert.equal(glyph.bodyPaintOffset, undefined, "the first painted RTL origin stays unchanged");
    assert.equal(glyph.paintIndex, undefined, "origin correction does not change paint order");
  }
});

it("does not treat an unresolved RTL tab as a measured text portion", () => {
  const text = "אב\tגד", length = encode(text).length;
  const line = docxBidiText<Style>(text, [{start: 0, end: text.length, length, bold: false, italic: false, size: 11, sizeCs: 11,
    fontFamily: "Arial", fontFamilyCs: "DejaVu Sans", autoKerning: true}], false, new AbortController().signal, "rtl")!.line(0, length);
  assert.ok(line.glyphs.some(glyph => glyph.unicode === "\t"));
  assert.ok(line.glyphs.every(glyph => glyph.bidiOriginOffset === 0 && glyph.bodyPaintOffset === undefined));
});

for (const kern of [false, true])
it(`rounds only the completed DOCX Hebrew boundary, including a wrapped edge (kern ${kern})`, () => {
  const text = "אבOne two", length = encode(text).length;
  const styles: Style[] = [{start: 0, end: text.length, length, bold: false, italic: false, size: 8, sizeCs: 8,
    fontFamily: "Arial", fontFamilyCs: "DejaVu Sans", autoKerning: kern}];
  const shared = docxBidiText(text, styles, false, new AbortController().signal)!;
  const body = docxBidiText(text, styles, false, new AbortController().signal, "ltr", undefined, true, false, true)!;
  const before = shared.line(0, length), after = body.line(0, length);
  assert.equal(body.widthAt(0), 5.34765625, "the first character keeps its fractional fitting advance");
  assert.equal(body.widthAt(0) + body.widthAt(2), 9.95, "the completed width rounds to 9.95, not the per-glyph sum 10");
  assert.equal(body.line(0, 4).width, 9.95, "a line ending at the completed run uses the same fitting width");
  assert.equal(body.line(0, 2).width, shared.line(0, 2).width, "a split inside the run has no completed-boundary correction");
  assert.deepEqual(after.glyphs.slice(0, 2), before.glyphs.slice(0, 2), "Hebrew glyph paint and advances are unchanged");
  const delta = 9.95 - 9.97265625;
  assert.ok(Math.abs(after.width - before.width - delta) < 1e-12);
  for (let i = 2; i < after.glyphs.length; i++) {
    assert.ok(Math.abs(after.glyphs[i]!.x - before.glyphs[i]!.x - delta) < 1e-12);
    assert.deepEqual({...after.glyphs[i], x: before.glyphs[i]!.x}, before.glyphs[i]);
  }
  assert.ok(Math.abs(Array.from({length}, (_, i) => body.widthAt(i)).reduce((a, b) => a + b, 0) - after.width) < 1e-12);
  assert.deepEqual({...body.line(4, length), anchor: undefined}, {...shared.line(4, length), anchor: undefined}, "Latin-only continuations retain their existing layout");
});

for (const properties of [
  {characterSpacing: 1}, {horizontalScale: 80}, {rotation: true}, {combine: true},
  {border: {color: "000000", width: 1, space: 1}}, {smallCaps: true}, {verticalAlign: "superscript"}
] as const)
it(`does not round transformed joined RTL widths: ${JSON.stringify(properties)}`, () => {
  const text = "אבOne", length = encode(text).length;
  const style: Style = {start: 0, end: text.length, length, bold: false, italic: false, size: 11, sizeCs: 11,
    fontFamily: "Arial", fontFamilyCs: "DejaVu Sans", autoKerning: true, ...properties};
  const shared = docxBidiText(text, [style], false, new AbortController().signal)!;
  const body = docxBidiText(text, [style], false, new AbortController().signal, "ltr", undefined, true, false, true)!;
  assert.deepEqual({...body.line(0, length), anchor: undefined}, {...shared.line(0, length), anchor: undefined}, "unqualified geometry stays on its existing path");
  for (let i = 0; i < length; i++) assert.equal(body.widthAt(i), shared.widthAt(i));
});

// Raw layout recorded before the RTL paint correction; these are not PDF advances.
for (const [size, prefix, width, positions, anchors] of [
  [8, "אב", 39.765625, [[4.625, 5.34765625], [0, 4.625]], [9.97265625, 4.625, 4.625, 0, 0]],
  [8, "אבא", 45.11328125, [[9.97265625, 5.34765625], [5.34765625, 4.625], [0, 5.34765625]], [15.3203125, 9.97265625, 9.97265625, 5.34765625, 5.34765625, 0, 0]],
  [11, "אב", 54.677734375, [[6.359375, 7.35302734375], [0, 6.359375]], [13.71240234375, 6.359375, 6.359375, 0, 0]],
  [11, "אבא", 62.03076171875, [[13.71240234375, 7.35302734375], [7.35302734375, 6.359375], [0, 7.35302734375]], [21.0654296875, 13.71240234375, 13.71240234375, 7.35302734375, 7.35302734375, 0, 0]],
  [12, "אב", 59.6484375, [[6.9375, 8.021484375], [0, 6.9375]], [14.958984375, 6.9375, 6.9375, 0, 0]],
  [12, "אבא", 67.669921875, [[14.958984375, 8.021484375], [8.021484375, 6.9375], [0, 8.021484375]], [22.98046875, 14.958984375, 14.958984375, 8.021484375, 8.021484375, 0, 0]]
] as const)
it(`keeps kerned Hebrew layout and shared-host paint: ${size}pt ${prefix}`, () => {
  const text = prefix + "One two", length = encode(text).length;
  const paragraph = docxBidiText<Style>(text, [{start: 0, end: text.length, length, bold: false, italic: false, size, sizeCs: size,
    fontFamily: "Arial", fontFamilyCs: "DejaVu Sans", autoKerning: true}], false, new AbortController().signal)!;
  const line = paragraph.line(0, length), rtl = line.glyphs.slice(0, prefix.length);
  assert.equal(line.width, width);
  assert.deepEqual(rtl.map(glyph => [glyph.x, glyph.advance]), positions);
  assert.deepEqual(Array.from({length: prefix.length}, (_, i) => paragraph.widthAt(i * 2)), positions.map(position => position[1]));
  assert.deepEqual(Array.from({length: anchors.length}, (_, i) => line.anchor(i)), anchors);
  assert.deepEqual(paragraph.line(0, length, width).glyphs, line.glyphs);
  const pdf = PdfDocument.create(), page = pdf.addPage();
  drawDocxBidiLine(pdf, page, line, 72, 700, size);
  for (const [i, glyph] of page.evaluateDisplayList().glyphs.slice(0, prefix.length).entries())
    assert.ok(Math.abs(glyph.matrix[4] - 72 - positions[i]![0]) < 0.000001, "shared-host PDF serialization keeps raw X");
});
