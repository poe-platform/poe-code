import { expect, it } from "vitest";
import type { PdfDisplayList } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it("counts full scanline pixels without recomputing subpixel boundaries", () => {
  const page: PdfDisplayList = {
    pageIndex: 0, rotation: 0, annotations: [], width: 64, height: 64,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x: 0, y: 0, width: 64, height: 64 }],
      strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }
    } }]
  };
  const min = Math.min;
  let boundaries = 0;
  Math.min = (...values: number[]) => {
    if (values.length === 2 && values[1] === 4 && values[0]! >= 4) boundaries++;
    return min(...values);
  };
  let pixels: Uint8Array;
  try {
    pixels = renderDisplayListToBitmap(page, { scale: 1 }).data;
  } finally { Math.min = min; }
  expect(pixels).toEqual(Uint8Array.from({ length: 64 * 64 * 4 }, (_, i) => i % 4 === 0 || i % 4 === 3 ? 255 : 0));
  expect(boundaries).toBeLessThan(64 * 4 * 2);
});

it.each([0.06, 0.125, 0.375, 0.99, -0.625])("preserves partial pixels and exact sample ties at x=%s", x => {
  const width = 3.25, y = 1.06, height = 2.75;
  const page: PdfDisplayList = {
    pageIndex: 0, rotation: 0, annotations: [], width: 8, height: 8,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x, y, width, height }],
      strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }
    } }]
  };
  const expected = new Uint8Array(8 * 8 * 4);
  for (let py = 0; py < 8; py++) for (let px = 0; px < 8; px++) {
    let count = 0;
    for (const dy of [0.125, 0.375, 0.625, 0.875]) for (const dx of [0.125, 0.375, 0.625, 0.875]) {
      if (px + dx >= x && px + dx <= x + width && py + dy >= 8 - y - height && py + dy < 8 - y) count++;
    }
    const at = (py * 8 + px) * 4;
    expected[at] = expected[at + 3] = 255;
    expected[at + 1] = expected[at + 2] = Math.round((1 - count / 16) * 255);
  }
  expect(renderDisplayListToBitmap(page, { scale: 1 }).data).toEqual(expected);
});
