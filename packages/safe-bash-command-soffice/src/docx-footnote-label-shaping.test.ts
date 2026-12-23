import assert from "node:assert/strict";
import {it} from "node:test";
import {docxBidiText} from "./docx-bidi.js";

for (const [fontFamily, label, expected] of [["Carlito", "1", 5.6], ["Carlito", "10", 11.15], ["Arial", "iv", 7.95]] as const)
it(`completes the shaped ${fontFamily} ${label} number without changing glyph metrics`, () => {
  const text = label + "Note", signal = new AbortController().signal;
  const style = {bold: false, italic: false, fontFamily, size: 11, autoKerning: true};
  const styles = [{...style, start: 0, length: label.length, noteLabel: true}, {...style, start: label.length, length: 4}];
  const control = docxBidiText(text, styles, false, signal)!;
  const footnote = docxBidiText(text, styles, false, signal, "ltr", undefined, true, true)!;
  const before = control.line(0, text.length), after = footnote.line(0, text.length);
  assert.deepEqual(after.glyphs.slice(0, label.length), before.glyphs.slice(0, label.length));
  assert.ok(Math.abs(after.glyphs[label.length]!.x - expected) < 0.0001);
  assert.ok(Math.abs(Array.from(label, (_, byte) => footnote.widthAt(byte)).reduce((a, b) => a + b, 0) - expected) < 0.0001);
  const shift = after.glyphs[label.length]!.x - before.glyphs[label.length]!.x;
  for (let i = label.length; i < after.glyphs.length; i++) {
    const glyph = after.glyphs[i]!, original = before.glyphs[i]!;
    // Device-pixel kerning offsets affect paint, not the measured glyph metrics.
    assert.deepEqual({...glyph, x: original.x, kerningPaintOffset: undefined}, {...original, kerningPaintOffset: undefined});
    assert.ok(Math.abs(glyph.x - original.x - shift) < 0.0001);
  }
  const tabs = new Map([[label.length, 36]]), tabText = label + "\tNote";
  const tabStyles = [styles[0]!, {...styles[1]!, length: 5}];
  const tabbed = docxBidiText(tabText, tabStyles, false, signal, "ltr", undefined, true, true)!.line(0, tabText.length, 100, tabs);
  const tabControl = docxBidiText(tabText, tabStyles, false, signal)!.line(0, tabText.length, 100, tabs);
  assert.deepEqual(tabbed.glyphs.filter(glyph => glyph.index > label.length), tabControl.glyphs.filter(glyph => glyph.index > label.length));
});
