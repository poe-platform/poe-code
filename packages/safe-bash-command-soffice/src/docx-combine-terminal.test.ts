import assert from "node:assert/strict";
import {it} from "node:test";
import {docxBidiText} from "./docx-bidi.js";

it("keeps terminal combined text from enlarging a note label on another wrapped line", () => {
  const base = {bold: false, italic: false, fontFamily: "Arial" as const, size: 12};
  const paragraph = docxBidiText("1 Before Ab12", [
    {...base, start: 0, length: 1, noteLabel: true},
    {...base, start: 1, length: 8},
    {...base, start: 9, length: 4, fontFamily: "Times New Roman", size: 18, combine: true}
  ], false, new AbortController().signal, "ltr", base)!;
  const full = paragraph.line(0, 13);
  assert.equal(full.glyphs[0]!.size, 12);
  assert.equal(full.glyphs[0]!.combineMetrics!.ascent, 16.8);
  const first = paragraph.line(0, 8);
  assert.equal(first.glyphs.map(glyph => glyph.unicode).join(""), "1 Before");
  assert.equal(first.glyphs[0]!.combineMetrics, undefined);
  const second = paragraph.line(9, 13);
  assert.equal(second.glyphs.map(glyph => glyph.unicode).join(""), "Ab12");
  assert.ok(second.glyphs.every(glyph => glyph.size === 9 && glyph.y === 5.65));
  assert.equal(second.glyphs[0]!.combineMetrics!.ascent, 14.05);
  assert.equal(paragraph.line(0, 13).glyphs[0]!.combineMetrics!.ascent, 16.8);
});
