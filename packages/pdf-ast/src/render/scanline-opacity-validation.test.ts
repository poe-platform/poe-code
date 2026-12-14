import { expect, it, vi } from "vitest";
import type { PdfDisplayList } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it("validates paint opacity independently of the number of scanlines", () => {
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 8, height: 256,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x: 0, y: 0, width: 8, height: 256 }],
      strokeWidth: 0, fillColor: { r: 0, g: 0, b: 0 }
    } }] };
  const finite = vi.spyOn(Number, "isFinite");
  let pixels: Uint8Array, calls: number;
  try {
    pixels = renderDisplayListToBitmap(page, { scale: 1 }).data;
    calls = finite.mock.calls.length;
  } finally { finite.mockRestore(); }
  expect(pixels).toEqual(Uint8Array.from({ length: 8 * 256 * 4 }, (_, i) => i % 4 === 3 ? 255 : 0));
  expect(calls).toBeLessThan(32);
});
