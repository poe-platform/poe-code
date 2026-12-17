import { expect, test } from "vitest";
import { PdfDocument, decodePng, renderDisplayListToPng } from "@poe-code/pdf-ast";
import { renderSvgDocument } from "./index.js";

// CSS color alpha applies independently to fill, stroke and text paint.
test.each([
  ["transparent", 0],
  ["rgba(255,0,0,0.5)", 128],
  ["#f008", 136],
  ["#ff000080", 128],
  ["rgba(255,0,0,1)", 255],
  ["red", 255],
] as const)("preserves %s alpha in PNG and vector PDF", async (color, alpha) => {
  const source = `<svg width="40" height="20" color="${color}"><g fill="currentColor" stroke="none"><rect width="8" height="20"/><path d="M12 0V20" fill="none" stroke="currentColor" stroke-width="4"/><text x="18" y="16" font-size="16">H</text></g><rect x="36" width="4" height="20" fill="red"/></svg>`;
  for (const format of ["png", "pdf"] as const) {
    const bytes = await renderSvgDocument(source, format);
    const image = decodePng(format === "png" ? bytes : renderDisplayListToPng(
      PdfDocument.load(bytes).getPage(0).evaluateDisplayList(), { scale: 4 / 3, transparent: true }
    ));
    expect([image.width, image.height]).toEqual([40, 20]);
    for (const x of [4, 12]) expect(image.data[(10 * 40 + x) * 4 + 3], `${format} paint at ${x}`).toBe(alpha);
    const textAlphas: number[] = [];
    for (let y = 0; y < 20; y++) for (let x = 18; x < 32; x++) textAlphas.push(image.data[(y * 40 + x) * 4 + 3]!);
    expect(Math.max(...textAlphas), `${format} text`).toBe(alpha);
    expect([...image.data.slice(38 * 4, 39 * 4)], `${format} opaque sibling`).toEqual([255, 0, 0, 255]);
  }
});

test("keeps fill and stroke alpha independent and composites over earlier paint", async () => {
  const source = '<svg width="20" height="20"><rect width="20" height="20" fill="blue"/><rect x="4" y="4" width="12" height="12" fill="#ff000080" stroke="#00ff0040" stroke-width="4"/></svg>';
  const image = decodePng(await renderSvgDocument(source, "png"));
  const pixel = (x: number, y: number) => [...image.data.slice((y * 20 + x) * 4, (y * 20 + x) * 4 + 4)];
  expect(pixel(10, 10)).toEqual([128, 0, 127, 255]);
  expect(pixel(3, 10)).toEqual([0, 64, 191, 255]);
  expect(pixel(5, 10)).toEqual([96, 64, 95, 255]);
});
