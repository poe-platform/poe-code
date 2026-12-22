import assert from "node:assert/strict";
import {it} from "node:test";
import {docxBidiText} from "./docx-bidi.js";

const signal = new AbortController().signal;
for (const text of ["👩🏽‍🍳", "👩‍👩‍👧‍👦", "🇵🇱", "1️⃣", "❤️"]) {
  it(`shapes ${text} as one drawable glyph across equivalent source runs`, () => {
    let start = 0;
    const styles = [...text].map(character => {
      const length = new TextEncoder().encode(character).length;
      const style = {start, length, bold: false, italic: false, size: 18};
      start += length;
      return style;
    });
    const shaped = docxBidiText(text, styles, false, signal)!;
    const line = shaped.line(0, start);
    assert.equal(line.glyphs.length, 1);
    const glyph = line.glyphs[0]!;
    assert.ok(glyph.font.getGlyphOutlineByGid(glyph.id).length);
    assert.equal(glyph.actualText ?? glyph.unicode, text);
    assert.ok(line.width > 0);
    assert.equal([...text].reduce((width, _character, index) => width + shaped.widthAt(new TextEncoder().encode([...text].slice(0, index).join("")).length), 0), line.width);
  });
}

it("still rejects characters without a drawable font", () => {
  assert.throws(() => docxBidiText("👩🏽‍🍳\u0378", [], false, signal), /supported font/);
});
