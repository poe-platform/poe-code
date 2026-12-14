import { expect, it, vi } from "vitest";
import type { PdfDisplayList } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it("classifies resident edges once rather than once per scanline", () => {
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 4, height: 1024,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x: 0, y: 0, width: 4, height: 1024 }],
      strokeWidth: 0, fillColor: { r: 0, g: 0, b: 0 }
    } }] };
  const isArray = vi.spyOn(Array, "isArray");
  let actual: Uint8Array, checks: number;
  try {
    actual = renderDisplayListToBitmap(page, { scale: 1 }).data;
    checks = isArray.mock.calls.length;
  } finally { isArray.mockRestore(); }
  expect(actual).toEqual(Uint8Array.from({ length: 4 * 1024 * 4 }, (_, i) => i % 4 === 3 ? 255 : 0));
  expect(checks).toBeLessThan(32);
});
