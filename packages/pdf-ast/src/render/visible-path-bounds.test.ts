import { expect, it, vi } from "vitest";
import type { PdfDisplayList } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it("stops checking visibility once a resident outline overlaps the window", () => {
  const page: PdfDisplayList = {
    pageIndex: 0, rotation: 0, annotations: [], width: 64, height: 64,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: Array.from({ length: 20 }, () => ({ kind: "rect" as const, x: 0, y: 0, width: 64, height: 64 })),
      strokeWidth: 0, fillColor: { r: 0, g: 0, b: 0 }
    } }]
  };
  const minimum = vi.spyOn(Math, "min");
  let pixels: Uint8Array, bounds: number;
  try {
    pixels = renderDisplayListToBitmap(page, { scale: 1 }).data;
    bounds = minimum.mock.calls.filter(args => args.length === 3).length;
  } finally { minimum.mockRestore(); }
  expect(pixels).toEqual(Uint8Array.from({ length: 64 * 64 * 4 }, (_, i) => i % 4 === 3 ? 255 : 0));
  expect(bounds).toBeLessThan(200);
});

it.each([
  { name: "off-page prefix", rectangles: [-96, 0], painted: true },
  { name: "off-page outline", rectangles: [-96, 96], painted: false },
  { name: "surrounding outline", rectangles: [-8], painted: true, size: 80 }
])("preserves coverage for $name", ({ rectangles, painted, size = 64 }) => {
  const page: PdfDisplayList = {
    pageIndex: 0, rotation: 0, annotations: [], width: 64, height: 64,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: rectangles.map(x => ({ kind: "rect" as const, x, y: size === 80 ? -8 : 0, width: size, height: size })),
      strokeWidth: 0, fillColor: { r: 0, g: 0, b: 0 }
    } }]
  };
  expect(renderDisplayListToBitmap(page, { scale: 1 }).data).toEqual(
    Uint8Array.from({ length: 64 * 64 * 4 }, (_, i) => i % 4 === 3 || !painted ? 255 : 0)
  );
});
