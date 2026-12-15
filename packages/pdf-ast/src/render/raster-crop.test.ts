import { expect, it } from "vitest";
import { PdfDocument } from "../document.js";
import { cropRgbaBitmap, getBitmapCropRect } from "./raster.js";

it("keeps bitmap extraction clipped while raster page slices pad signed origins", () => {
  const doc = PdfDocument.create(), page = doc.addPage([8, 8]);
  // Artwork beyond the page must not leak into the padding.
  page.drawRect({ x: -8, y: -8, width: 24, height: 24, fill: { r: 1, g: 0, b: 0 } });
  const cropRect = { x: -2, y: -3, width: 6, height: 6 };
  expect(getBitmapCropRect(8, 8, cropRect)).toEqual({ x: 0, y: 0, width: 6, height: 6 });
  const extracted = cropRgbaBitmap(page.renderToBitmap({ scale: 1 }), cropRect);
  expect([...extracted.data.slice(0, 4)]).toEqual([255, 0, 0, 255]);
  for (const transparent of [false, true]) {
    const bitmap = page.renderToBitmap({ scale: 1, cropRect, transparent });
    expect([bitmap.width, bitmap.height]).toEqual([6, 6]);
    for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) {
      const expected = x < 2 || y < 3 ? transparent ? [0, 0, 0, 0] : [255, 255, 255, 255] : [255, 0, 0, 255];
      expect([...bitmap.data.slice((y * 6 + x) * 4, (y * 6 + x + 1) * 4)]).toEqual(expected);
    }
  }
});
