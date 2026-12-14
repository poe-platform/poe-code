import { expect, it, vi } from "vitest";
import type { PdfDisplayList } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it("skips compositing rows between disconnected fill contours", () => {
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 8, height: 256,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x: 0, y: 0, width: 8, height: 4 },
        { kind: "rect", x: 0, y: 252, width: 8, height: 4 }],
      strokeWidth: 0, fillColor: { r: 0, g: 0, b: 0 }
    } }] };
  const finite = vi.spyOn(Number, "isFinite");
  let pixels: Uint8Array, calls: number;
  try {
    pixels = renderDisplayListToBitmap(page, { scale: 1 }).data;
    calls = finite.mock.calls.length;
  } finally { finite.mockRestore(); }
  expect(pixels).toEqual(Uint8Array.from({ length: 8 * 256 * 4 }, (_, i) => {
    const y = Math.floor(i / 32);
    return i % 4 === 3 || (y >= 4 && y < 252) ? 255 : 0;
  }));
  // Alpha validation belongs to painted rows, not the 248-row empty gap.
  expect(calls).toBeLessThan(100);
});
