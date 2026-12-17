import { expect, test } from "vitest";
import { PdfDocument } from "@poe-code/pdf-ast";
import { renderSvgDocument } from "./index.js";

async function glyphs(content: string) {
  return PdfDocument.load(await renderSvgDocument(`<svg width="200" height="80">${content}</svg>`, "pdf")).getPage(0).evaluateDisplayList().glyphs;
}

test("lays out mixed text and nested spans in document order", async () => {
  const result = await glyphs('<text x="10" y="30" font-family="monospace" font-size="10">A<tspan fill="red" dx="2">B<tspan font-weight="bold">C</tspan></tspan>D</text>');
  expect(result.map(g => g.unicode).join("")).toBe("ABCD");
  expect(result.map(g => g.matrix[4])).toEqual([7.5, 13.5, 18, 22.5]);
  expect(result[1]!.color).toMatchObject({ r: 1, g: 0, b: 0 });
  expect(result.map(g => g.fontName)).toEqual(["Courier", "Courier", "Courier-Bold", "Courier"]);
});

test("selects generic font families, weight and style and paints stroke-only text", async () => {
  const result = await glyphs('<g font-family="serif" font-weight="bold" font-style="italic"><text x="10" y="30" fill="none" stroke="red">A</text></g>');
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({ fontName: "Times-BoldItalic", renderMode: 1 });
});

test("applies stylesheet specificity, inline declarations, and language fallback", async () => {
  const result = await glyphs('<style>text { fill: blue } .label { fill:red; font-family:monospace } #chosen { fill:green }</style><switch><text systemLanguage="fr">Non</text><text id="chosen" class="label" x="10" y="30" style="font-weight:bold">Yes</text><text>Never</text></switch>');
  expect(result.map(g => g.unicode).join("")).toBe("Yes");
  expect(result[0]).toMatchObject({ fontName: "Courier-Bold", color: { r: 0, g: 0.501961, b: 0 } });
});

test("positions character lists, rotation, spacing, and a centered mixed-span chunk", async () => {
  const positioned = await glyphs('<text x="10 30" y="30" dx="1 2" rotate="0 90" font-family="monospace" font-size="10">AB</text>');
  expect(positioned.map(g => g.matrix[4])).toEqual([8.25, 24]);
  expect(positioned[1]!.matrix[0]).toBeCloseTo(0);
  const centered = await glyphs('<text x="100" y="30" text-anchor="middle" font-family="monospace" font-size="10" letter-spacing="2">A<tspan>B</tspan></text>');
  expect(centered[0]!.matrix[4]).toBe(69);
  expect(centered[1]!.matrix[4]).toBe(75);
});

test("fits textLength by spacing or by scaling glyphs", async () => {
  for (const adjust of ["spacing", "spacingAndGlyphs"]) {
    const result = await glyphs(`<text x="10" y="30" font-family="monospace" font-size="10" textLength="24" lengthAdjust="${adjust}">AB</text>`);
    expect(result[0]!.matrix[4]).toBe(7.5);
    expect(result[1]!.matrix[4]).toBe(adjust === "spacing" ? 21 : 16.5);
    expect(result[1]!.advanceWidth).toBeCloseTo(adjust === "spacing" ? 4.5 : 9);
  }
});

test("preserves text stroke paint and rejects unsupported effects on spans", async () => {
  const result = await glyphs('<text x="10" y="30" fill="blue" stroke="red" stroke-width="2">A</text>');
  expect(result[0]!.outline).toMatchObject({ fillColor: { r: 0, g: 0, b: 1 }, strokeColor: { r: 1, g: 0, b: 0 } });
  await expect(glyphs('<text><tspan opacity="0.5">A</tspan></text>')).rejects.toThrow("opacity");
});

test("collapses whitespace across spans, preserves xml:space, and advances hidden spans", async () => {
  const normal = await glyphs('<text x="10" y="30" font-family="monospace">  A <tspan>  B </tspan> C  </text>');
  expect(normal.map(g => g.unicode).join("")).toBe("A B C");
  const preserved = await glyphs('<text x="10" y="30" xml:space="preserve"> A <tspan> B </tspan> </text>');
  expect(preserved.map(g => g.unicode).join("")).toBe(" A  B  ");
  const hidden = await glyphs('<text x="10" y="30" font-size="10" font-family="monospace">A<tspan visibility="hidden">B</tspan>C</text>');
  expect(hidden.map(g => g.unicode).join("")).toBe("AC");
  expect(hidden[1]!.matrix[4]).toBe(16.5);
});

test("inherits computed relative font sizes without multiplying them at each span", async () => {
  const result = await glyphs('<g font-size="20"><text x="10" y="30" font-size="50%">A<tspan font-size="2em">B<tspan>C</tspan></tspan>D</text></g>');
  expect(result.map(g => g.fontSize)).toEqual([7.5, 15, 15, 7.5]);
});

test("CSS cascade respects important, source order and descendant selectors", async () => {
  const result = await glyphs('<style>g text { fill:blue } g > text.label { fill:red !important } #chosen { fill:green } .label { font-style:italic } .label { font-weight:bold }</style><g><text id="chosen" class="label" x="10" y="30" style="fill:black">A</text></g>');
  expect(result[0]).toMatchObject({ color: { r: 1, g: 0, b: 0 }, fontName: "Helvetica-BoldOblique" });
});
