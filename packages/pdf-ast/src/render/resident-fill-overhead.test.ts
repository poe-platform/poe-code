import { expect, it, vi } from "vitest";
import type { PdfDisplayList, PdfPaintOperation } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it("computes full-height vertical crossings once per pixel row", () => {
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 8, height: 128,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x: 0, y: 0, width: 8, height: 128 }],
      strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }
    } }] };
  const ceil = vi.spyOn(Math, "ceil");
  let pixels: Uint8Array, calls: number;
  try {
    pixels = renderDisplayListToBitmap(page, { scale: 1 }).data;
    calls = ceil.mock.calls.length;
  } finally { ceil.mockRestore(); }
  expect(pixels).toEqual(Uint8Array.from({ length: 8 * 128 * 4 }, (_, i) => i % 4 === 0 || i % 4 === 3 ? 255 : 0));
  expect(calls).toBeLessThan(200);
});

it("fills resident outlines without creating iterators for each scanline band", () => {
  const operation: PdfPaintOperation = { kind: "path", value: {
    segments: [{ kind: "rect", x: 0, y: 0, width: 8, height: 128 }],
    strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }
  } };
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 8, height: 128, paths: [], glyphs: [], images: [],
    operations: Array.from({ length: 16 }, () => operation) };
  const prototype = Object.getPrototypeOf(Object.getPrototypeOf((function* () {})()));
  const next = vi.spyOn(prototype, "next");
  let resumes: number;
  let pixels: Uint8Array;
  try {
    pixels = renderDisplayListToBitmap(page, { scale: 1 }).data;
    resumes = next.mock.calls.length;
  } finally { next.mockRestore(); }
  expect(pixels).toEqual(Uint8Array.from({ length: 8 * 128 * 4 }, (_, i) => i % 4 === 0 || i % 4 === 3 ? 255 : 0));
  // Sixteen fills need no iterator per resident band or collapsed-edge array.
  // The original path resumes 291 times; leave room for unrelated raster yields.
  expect(resumes).toBeLessThan(200);
});

it("traverses resident crossings without allocating an iterator per subpixel row", () => {
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 8, height: 128,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x: 0, y: 0, width: 8, height: 128 }],
      strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }
    } }] };
  const iterator = Array.prototype[Symbol.iterator];
  let edgeIterators = 0;
  Array.prototype[Symbol.iterator] = function (this: unknown[]) {
    const first = this[0];
    if (first && typeof first === "object" && "x0" in first && "y1" in first) edgeIterators++;
    return iterator.call(this);
  };
  let pixels: Uint8Array;
  try { pixels = renderDisplayListToBitmap(page, { scale: 1 }).data; }
  finally { Array.prototype[Symbol.iterator] = iterator; }
  expect(pixels).toEqual(Uint8Array.from({ length: 8 * 128 * 4 }, (_, i) => i % 4 === 0 || i % 4 === 3 ? 255 : 0));
  // Band selection and geometry traversal may iterate; the 512 subpixel rows must not.
  expect(edgeIterators).toBeLessThan(100);
});
