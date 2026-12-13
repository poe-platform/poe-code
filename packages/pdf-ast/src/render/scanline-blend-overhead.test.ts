import { expect, it } from "vitest";
import type { PdfDisplayList } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it("clamps a translucent scanline paint once per row instead of once per pixel", () => {
  const page: PdfDisplayList = {
    pageIndex: 0, rotation: 0, annotations: [], width: 64, height: 64,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x: 0, y: 0, width: 64, height: 64 }],
      strokeWidth: 0, fillColor: { r: 0.2, g: 0.4, b: 0.8 }, fillAlpha: 0.5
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
  expect(pixels).toEqual(Uint8Array.from({ length: 64 * 64 * 4 }, (_, i) => [153, 179, 230, 255][i % 4]!));
  expect(clamps).toBeLessThanOrEqual(64);
});
