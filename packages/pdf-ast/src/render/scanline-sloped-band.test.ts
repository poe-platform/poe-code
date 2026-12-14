import { expect, it, vi } from "vitest";
import type { PdfDisplayList } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it("does not calculate vertical reuse boundaries after a sloped crossing", () => {
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 16, height: 64,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "move", x: 1, y: 0 }, { kind: "line", x: 8, y: 64 },
        { kind: "line", x: 15, y: 0 }, { kind: "close" }],
      strokeWidth: 0, fillColor: { r: 0, g: 0, b: 0 }
    } }] };
  const ceil = vi.spyOn(Math, "ceil");
  let pixels: Uint8Array, boundaryCalls: number;
  try {
    pixels = renderDisplayListToBitmap(page, { scale: 1 }).data;
    // 64 - 0.875 is the edge-end boundary, distinct from crossing x values.
    boundaryCalls = ceil.mock.calls.filter(([value]) => value === 63.125).length;
  } finally { ceil.mockRestore(); }
  expect(boundaryCalls).toBe(0);
  // Rendering each row independently prevents reuse across rows.
  const expected = new Uint8Array(16 * 64 * 4);
  for (let y = 0; y < 64; y++) {
    expected.set(renderDisplayListToBitmap({ ...page, height: 1, origin: [0, 63 - y] },
      { scale: 1 }).data, y * 16 * 4);
  }
  expect(pixels).toEqual(expected);
});
