import { expect, it, vi } from "vitest";
import type { PdfDisplayList, PdfPaintOperation } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it.each([false, true])("reuses coverage storage for shrinking paints without views (clip=%s)", clip => {
  const operations: PdfPaintOperation[] = [];
  for (const width of [64, 31, 8, 1]) operations.push({ kind: "path", value: {
    segments: [{ kind: "rect", x: 0, y: 0, width, height: 16 }],
    clipPaths: clip ? [{ segments: [{ kind: "move", x: 0, y: 0 },
      { kind: "line", x: width, y: 16 }, { kind: "line", x: width, y: 0 },
      { kind: "close" }], fillRule: "nonzero" }] : undefined,
    strokeWidth: 0, fillColor: { r: width / 64, g: 0, b: 0 }
  } });
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 64, height: 16,
    paths: [], glyphs: [], images: [], operations };
  const subarray = vi.spyOn(Uint8Array.prototype, "subarray");
  let actual: Uint8Array, views: number;
  try {
    actual = renderDisplayListToBitmap(page, { scale: 1 }).data;
    views = subarray.mock.calls.length;
  } finally { subarray.mockRestore(); }
  // Separate renders have no oversized scratch buffer from a previous paint.
  const expected = new Uint8Array(64 * 16 * 4).fill(255);
  for (const operation of operations) {
    const layer = renderDisplayListToBitmap({ ...page, operations: [operation] }, { scale: 1, transparent: true }).data;
    for (let at = 0; at < layer.length; at += 4) {
      const alpha = layer[at + 3]! / 255;
      for (let channel = 0; channel < 3; channel++) expected[at + channel] = Math.round(layer[at + channel]! * alpha + expected[at + channel]! * (1 - alpha));
    }
  }
  expect(actual).toEqual(expected);
  expect(views).toBe(0);
});
