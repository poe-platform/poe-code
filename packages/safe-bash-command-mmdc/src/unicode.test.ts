import assert from "node:assert/strict";
import { test } from "node:test";
import { getEmbeddedFont, getGlyphOutline, measureTextBlock, renderMermaidPdf, renderMermaidPng } from "./index.js";

test("handwriting covers Latin Extended-A and decomposed Czech and Vietnamese", () => {
  const { cmap } = getEmbeddedFont("gallery");
  for (let cp = 0xc0; cp <= 0x17f; cp++) assert.ok(cmap.has(cp), cp.toString(16));
  for (const text of ["Říjen", "Tiếng Việt", "Łódź", "Zürich"]) {
    const options = { fontFamily: "gallery" as const, fontSize: 18, lineHeight: 24 };
    assert.deepEqual(measureTextBlock(text.normalize("NFD"), options), measureTextBlock(text, options));
  }
});

test("sparse supplementary and BMP glyphs have distinct ink in exports", () => {
  const labels = "認Ж한😀𐌰𒀀𓀀𠀀";
  const ink = new Set([...labels].map(c => JSON.stringify(getGlyphOutline(c.codePointAt(0)!)?.contours)));
  assert.equal(ink.size, [...labels].length);
  for (const c of labels) assert.ok(getGlyphOutline(c.codePointAt(0)!)?.contours.length);
  const source = 'flowchart LR\n A["' + labels + '"]';
  assert.ok(renderMermaidPdf(source).pdf.length);
  assert.ok(renderMermaidPng(source).png.length);
});

test("combining marks and emoji selectors do not add spacing", () => {
  for (const cp of [0x030c, 0x200d, 0xfe0f, 0xe0100]) {
    assert.equal(getGlyphOutline(cp)?.advanceWidth, 0);
  }
});
