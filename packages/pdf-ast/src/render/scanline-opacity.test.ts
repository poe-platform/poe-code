import { expect, it, vi } from "vitest";
import type { PdfDisplayList } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it("bounds normal opacity without clamping each covered pixel twice", () => {
  const page: PdfDisplayList = {
    pageIndex: 0, rotation: 0, annotations: [], width: 64, height: 64,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x: 0, y: 0, width: 64, height: 64 }],
      strokeWidth: 0, fillColor: { r: 0, g: 0, b: 0 }, fillAlpha: 0.5
    } }]
  };
  const minimum = vi.spyOn(Math, "min");
  let pixels: Uint8Array, calls: number;
  try {
    pixels = renderDisplayListToBitmap(page, { scale: 1 }).data;
    calls = minimum.mock.calls.length;
  } finally { minimum.mockRestore(); }
  expect(pixels).toEqual(Uint8Array.from({ length: 64 * 64 * 4 }, (_, i) => i % 4 === 3 ? 255 : 128));
  expect(calls).toBeLessThan(1000);
});
