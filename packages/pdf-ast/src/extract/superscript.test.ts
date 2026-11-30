import { expect, it } from "vitest";
import type { PdfPlacedGlyph } from "../ast.js";
import { PdfTextGlyphOrder, sameTextLine } from "./text-glyphs.js";

function glyph(x: number, y: number, fontSize: number): PdfPlacedGlyph {
  return { unicode: "1", charCode: 49, bbox: [x, y, x + 4, y + fontSize], baselineY: y,
    advanceWidth: 4, matrix: [1, 0, 0, 1, x, y], fontSize, fontName: "Helvetica", color: { r: 0, g: 0, b: 0 } };
}

it("orders Word/Quartz superscripts along the body line in either comparison direction", () => {
  const body = glyph(390, 589.74, 12), raised = glyph(400.68, 595.26, 7.92);
  const order = new PdfTextGlyphOrder();
  for (const marker of [raised, glyph(400.68, 589.26, 7.92)]) {
    expect(sameTextLine(body, marker)).toBe(true);
    expect(sameTextLine(marker, body)).toBe(true);
    expect(order.compare(body, marker)).toBeLessThan(0);
    expect(order.compare(marker, body)).toBeGreaterThan(0);
  }
});

it("keeps the ordinary tolerance for equal-size lines, lowered small text and distant superscripts", () => {
  const body = glyph(390, 589.74, 12);
  for (const separate of [glyph(400, 595.26, 12), glyph(400, 584.22, 7.92), glyph(400, 597, 7.92)]) {
    expect(sameTextLine(body, separate)).toBe(false);
    expect(sameTextLine(separate, body)).toBe(false);
  }
});
