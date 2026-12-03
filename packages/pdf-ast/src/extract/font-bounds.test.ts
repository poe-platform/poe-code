import { expect, it } from "vitest";
import { PdfDocument } from "../document.js";
import { cosArray, cosDict, cosName, cosNumber } from "../ast.js";
import { htmlTextBBox } from "./text-glyphs.js";
import { resolvePageFonts } from "../fonts/resolve.js";

for (const [size, bottom, top] of [[12, 117.516, 128.616], [20, 115.86, 134.36]] as const) {
  it(`uses Helvetica ascent and descent for ${size}pt word bounds`, () => {
    const doc = PdfDocument.create();
    doc.addPage([216, 144]).drawText("Hello", { x: 20, y: 120, size });
    const word = doc.extractPage(0).blocks[0]!.lines[0]!.words[0]!;
    expect(word.text).toBe("Hello");
    expect(word.bbox[1]).toBeCloseTo(bottom, 6);
    expect(word.bbox[3]).toBeCloseTo(top, 6);
  });
}

for (const [name, matrix, bounds] of [
  ["rotation", [0, 12, -12, 0, 20, 120], [11.384, 120, 22.484, 128.004]],
  ["opposite rotation", [0, -12, 12, 0, 20, 120], [17.516, 111.996, 28.616, 120]],
  ["scaled rotation", [0, 12, -18, 0, 20, 120], [7.076, 120, 23.726, 128.004]],
  ["shear", [12, 0, 9, 12, 20, 120], [20, 116.895, 28.004, 130.77]]
] as const) {
  it(`uses the vertical axis length for ${name} without changing the glyph matrix or horizontal size`, () => {
    const doc = PdfDocument.create(), page = doc.addPage([216, 180]);
    page.drawText("A", { x: 20, y: 120, size: 1 });
    page.setRawContentStream(`BT /F1 1 Tf ${matrix.join(" ")} Tm (A) Tj ET`);
    const glyph = page.evaluateDisplayList().glyphs[0]!;
    expect(glyph.matrix).toEqual(matrix);
    expect(glyph.fontSize).toBe(12);
    expect(glyph.baselineY).toBe(120);
    bounds.forEach((value, index) => expect(glyph.bbox[index]).toBeCloseTo(value, 6));
    expect(htmlTextBBox(glyph)).toEqual(glyph.bbox);
  });
}

for (const cid of [false, true]) {
  it(`reads ${cid ? "CID" : "simple"} font descriptor bounds and normalizes their signs`, () => {
    const doc = PdfDocument.create();
    const descriptor = doc.cos.allocateObject(cosDict({ Ascent: cosNumber(-850), Descent: cosNumber(250) }));
    const font = cid
      ? cosDict({ Subtype: cosName("Type0"), DescendantFonts: cosArray([cosDict({ FontDescriptor: descriptor })]) })
      : cosDict({ Subtype: cosName("TrueType"), FontDescriptor: descriptor });
    const resolved = resolvePageFonts(doc.cos, cosDict({ Font: cosDict({ F1: font }) })).get("F1")!;
    expect(resolved.ascent).toBe(0.85);
    expect(resolved.descent).toBe(-0.25);
  });
}

for (const [matrix, bbox, expected] of [
  [[1, 0, 0, 1, 50, 50], [50, 41, 60, 72], [50, 42, 60, 71]],
  [[0, 1, -1, 0, 50, 50], [28, 50, 59, 60], [29, 50, 58, 60]],
  [[-1, 0, 0, -1, 50, 50], [40, 28, 50, 59], [40, 29, 50, 58]],
  [[-1, 0, 0, 1, 50, 50], [40, 41, 50, 72], [40, 42, 50, 71]],
  [[0, -1, -1, 0, 50, 50], [28, 40, 59, 50], [29, 40, 58, 50]],
  [[0, -1, 1, 0, 50, 50], [41, 40, 72, 50], [42, 40, 71, 50]],
  [[1, 0, 0, 2, 50, 50], [50, 32, 60, 94], [50, 34, 60, 92]],
] as const) it(`caps HTML metrics along the normal axis (${matrix})`, () => {
  const glyph = { matrix, bbox, baselineY: 50, advanceWidth: 10, fontSize: 20 };
  expect(htmlTextBBox(glyph)).toEqual(expected);
  expect(glyph.bbox).toBe(bbox);
});
