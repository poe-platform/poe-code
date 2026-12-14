import { expect, it } from "vitest";
import type { PdfDisplayList } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it.each([0.5, 1])("clamps a scanline paint once across all rows (alpha=%s)", alpha => {
  const page: PdfDisplayList = {
    pageIndex: 0, rotation: 0, annotations: [], width: 64, height: 64,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x: 0, y: 0, width: 64, height: 64 }],
      strokeWidth: 0, fillColor: { r: 0.2, g: 0.4, b: 0.8 }, fillAlpha: alpha
    } }]
  };
  const min = Math.min;
  let clamps = 0;
  Math.min = (...values: number[]) => {
    if (values.length === 2 && values[0] === 1 && values[1] === 0.2) clamps++;
    return min(...values);
  };
  let pixels: Uint8Array;
  try { pixels = renderDisplayListToBitmap(page, { scale: 1 }).data; }
  finally { Math.min = min; }
  const expected = alpha === 1 ? [51, 102, 204, 255] : [153, 179, 230, 255];
  expect(pixels).toEqual(Uint8Array.from({ length: 64 * 64 * 4 }, (_, i) => expected[i % 4]!));
  expect(clamps).toBe(1);
});
