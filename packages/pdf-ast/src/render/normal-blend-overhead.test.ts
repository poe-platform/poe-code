import { expect, it } from "vitest";
import type { PdfDisplayList } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it("paints normal coverage without allocating and iterating a color tuple per pixel", () => {
  const page: PdfDisplayList = {
    pageIndex: 0, rotation: 0, annotations: [], width: 64, height: 64,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x: 0, y: 0, width: 64, height: 64 }],
      strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }, fillAlpha: 0.5
    } }]
  };
  const iterator = Array.prototype[Symbol.iterator];
  let iterations = 0;
  Array.prototype[Symbol.iterator] = function () { iterations++; return iterator.call(this); };
  let pixels: Uint8Array;
  try {
    pixels = renderDisplayListToBitmap(page, { scale: 1 }).data;
  } finally { Array.prototype[Symbol.iterator] = iterator; }
  expect(pixels).toEqual(Uint8Array.from({ length: 64 * 64 * 4 }, (_, i) => i % 4 === 0 || i % 4 === 3 ? 255 : 128));
  // Geometry iteration is bounded by rows and edges, not painted pixels.
  expect(iterations).toBeLessThan(1000);
});

it.each([undefined, "Normal", "Compatible"])("preserves normal blending over opaque and transparent pixels (%s)", blendMode => {
  const page: PdfDisplayList = {
    pageIndex: 0, rotation: 0, annotations: [], width: 1, height: 1,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x: 0, y: 0, width: 1, height: 1 }],
      strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }, fillAlpha: 0.5, blendMode
    } }]
  };
  expect([...renderDisplayListToBitmap(page, { scale: 1 }).data]).toEqual([255, 128, 128, 255]);
  expect([...renderDisplayListToBitmap(page, { scale: 1, transparent: true }).data]).toEqual([255, 0, 0, 128]);
  const twice = { ...page, operations: [...page.operations!, page.operations![0]!] };
  expect([...renderDisplayListToBitmap(twice, { scale: 1 }).data]).toEqual([255, 64, 64, 255]);
  expect([...renderDisplayListToBitmap(twice, { scale: 1, transparent: true }).data]).toEqual([255, 0, 0, 192]);
});
