import assert from "node:assert/strict";
import {it} from "node:test";
import {docxBidiText} from "./docx-bidi.js";

const signal = new AbortController().signal;
const encode = (text: string) => new TextEncoder().encode(text);
const style = {fontFamily: "Arial", size: 14, bold: false, italic: false, autoKerning: true} as const;
const shape = (text: string, styles: Parameters<typeof docxBidiText>[1]) => docxBidiText(text, styles, false, signal)!;

for (const pair of ["AV", "To", " T"])
for (const family of ["Arial", "Times New Roman", "Courier"] as const)
for (const reset of [false, true])
it(`owns ${pair} outgoing width before ${family}, reset=${reset}`, () => {
  const joined = shape(pair, [{...style, start: 0, length: 2}]);
  const split = shape(pair, [{...style, start: 0, length: 1},
    {...style, fontFamily: family, autoKerning: !reset, start: 1, length: 1}]);
  const first = shape(pair[0]!, [{...style, start: 0, length: 1}]);
  const second = shape(pair[1]!, [{...style, fontFamily: family, start: 0, length: 1}]);
  // Pair advance is owned once, by the preceding font, in fitting and paint.
  assert.equal(split.widthAt(0), joined.widthAt(0));
  assert.equal(split.widthAt(1), second.widthAt(0));
  const line = split.line(0, 2);
  assert.equal(line.glyphs[0]!.x, 0);
  assert.equal(line.glyphs[1]!.x, joined.widthAt(0));
  assert.equal(line.width, joined.widthAt(0) + second.widthAt(0));
  assert.equal(line.glyphs[0]!.font, first.fontAt(0)!.font);
  assert.equal(line.glyphs[1]!.font, second.fontAt(0)!.font);
  // A line ending at the family boundary must not retain the next line's pair.
  assert.equal(split.line(0, 1).width, first.widthAt(0));
  assert.equal(split.line(1, 2).width, second.widthAt(0));
  const off = shape(pair, [{...style, autoKerning: false, start: 0, length: 1},
    {...style, fontFamily: family, start: 1, length: 1}]);
  assert.equal(off.widthAt(0), first.widthAt(0));
});

for (const separator of ["\t", "\n", "\r", "\u00a0", "\u200e", "\u202b", "\u05d0", "\u0627", "\u0301"])
it(`keeps outgoing context bounded by ${JSON.stringify(separator)}`, () => {
  const text = "A" + separator + "V", boundary = encode("A" + separator).length;
  const shaped = shape(text, [{...style, start: 0, length: boundary},
    {...style, fontFamily: "Times New Roman", start: boundary, length: 1}]);
  const preceding = shape("A" + separator, [{...style, start: 0, length: boundary}]);
  for (let byte = 0; byte < boundary; byte++) assert.equal(shaped.widthAt(byte), preceding.widthAt(byte));
});

for (const boundary of [
  {footnoteReference: true}, {noteLabel: true}, {verticalAlign: "superscript" as const},
  {smallCaps: true}, {rotation: true}, {size: 12}
]) it(`keeps special family boundaries independent: ${JSON.stringify(boundary)}`, () => {
  const shaped = shape("AV", [{...style, start: 0, length: 1},
    {...style, ...boundary, fontFamily: "Times New Roman", start: 1, length: 1}]);
  const preceding = shape("AV", [{...style, autoKerning: false, start: 0, length: 1},
    {...style, ...boundary, fontFamily: "Times New Roman", start: 1, length: 1}]);
  assert.equal(shaped.widthAt(0), preceding.widthAt(0));
});

it("retains shaping cancellation and working limits", () => {
  const controller = new AbortController(), reason = new Error("stop shaping");
  controller.abort(reason);
  assert.throws(() => docxBidiText("AV", [{...style, start: 0, length: 2}], false, controller.signal), error => error === reason);
  assert.throws(() => shape("A".repeat(65537), [{...style, start: 0, length: 65537}]), /working limit/);
  assert.throws(() => shape("AV", Array.from({length: 65537}, () => ({...style, start: 0, length: 1}))), /working limit/);
});
