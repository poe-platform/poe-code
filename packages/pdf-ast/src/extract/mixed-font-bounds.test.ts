import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PdfDocument } from "../document.js";
import { extractPageFromDisplayList } from "./text.js";

it("keeps the first font's perpendicular word bounds", () => {
  const doc = PdfDocument.load(readFileSync(new URL("../fixtures/pdfjs-bug1539074.1.pdf", import.meta.url)));
  const page = doc.extractPage(0, { mode: "bbox" });
  const word = page.blocks[0]!.lines[0]!.words[0]!;
  expect(word.text).toBe("xxxxxxxxxxxxx");
  expect(word.bbox[3]).toBeCloseTo(841.89 - 69.2625856, 6);
});

for (const change of ["size", "baseline", "orientation"] as const) {
  it(`still unions glyph bounds when ${change} changes`, () => {
    const doc = PdfDocument.create(), page = doc.addPage([200, 200]);
    page.drawText("AB", { x: 20, y: 100, size: 12 });
    const display = page.evaluateDisplayList();
    const first = display.glyphs[0]!, second = display.glyphs[1]!;
    const glyph = { ...second, bbox: [second.bbox[0], 95, second.bbox[2], 115] as [number, number, number, number],
      matrix: [...second.matrix] as [number, number, number, number, number, number],
      ...(change === "size" ? { fontSize: 13 } : {}) };
    if (change === "baseline") glyph.matrix[5] += 1;
    if (change === "orientation") glyph.matrix[1] = 0.1;
    const extracted = extractPageFromDisplayList({ ...display, glyphs: [first, glyph] }, { mode: "bbox" });
    const words = extracted.blocks.flatMap(b => b.lines.flatMap(l => l.words));
    expect(words).toHaveLength(change === "orientation" ? 2 : 1);
    expect(words.at(-1)!.bbox[1]).toBe(95);
    expect(words.at(-1)!.bbox[3]).toBe(115);
  });
}
