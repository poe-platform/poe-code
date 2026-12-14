import { expect, it, vi } from "vitest";
import type { PdfDisplayList, PdfPaintOperation } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it.each([false, true])("reuses bounded scanline buffers across paints (clip=%s)", clip => {
  const operation: PdfPaintOperation = { kind: "path", value: {
    segments: [{ kind: "rect", x: 2, y: 2, width: 8, height: 8 }],
    ...(clip ? { clipPaths: [{ fillRule: "nonzero" as const, segments: [
      { kind: "move" as const, x: 2, y: 2 }, { kind: "line" as const, x: 10, y: 2 },
      { kind: "line" as const, x: 6, y: 10 }, { kind: "close" as const }
    ] }] } : {}),
    fillColor: { r: 1, g: 0, b: 0 }, strokeWidth: 0
  } };
  const page: PdfDisplayList = { pageIndex: 0, width: 16, height: 16, rotation: 0,
    annotations: [], paths: [], glyphs: [], images: [],
    operations: Array.from({ length: 64 }, () => operation) };
  const expected = renderDisplayListToBitmap(page, { scale: 1 });
  let crossings = 0, rows = 0;
  vi.stubGlobal("Uint8Array", new Proxy(Uint8Array, { construct(target, args) {
    if (typeof args[0] === "number" && args[0] > 4 && args[0] <= page.width) rows++;
    return Reflect.construct(target, args);
  } }));
  vi.stubGlobal("Float64Array", new Proxy(Float64Array, { construct(target, args) {
    crossings++;
    return Reflect.construct(target, args);
  } }));
  let actual;
  try { actual = renderDisplayListToBitmap(page, { scale: 1 }); }
  finally { vi.unstubAllGlobals(); }
  expect(actual.data).toEqual(expected.data);
  // Clipping and paint consume at most 128 sorted crossings sequentially.
  expect(crossings).toBe(clip ? 2 : 1);
  // One coverage row is shared by clips and paints within this layer.
  expect(rows).toBe(1);
});

it("ignores stale coverage and crossings when successive outlines grow and shrink", () => {
  const widths = [1, 8, 2, 14, 3];
  const page: PdfDisplayList = { pageIndex: 0, width: 16, height: 12, rotation: 0,
    annotations: [], paths: [], glyphs: [], images: [], operations: widths.map((width, i) => ({
      kind: "path", value: {
        segments: Array.from({ length: i % 2 ? 4 : 1 }, () => ({
          kind: "rect", x: 1, y: i * 2 + 1, width, height: 1
        })),
        fillColor: { r: 1, g: 0, b: 0 }, strokeWidth: 0
      }
    })) };
  const expected = new Uint8Array(page.width * page.height * 4).fill(255);
  for (let i = 0; i < widths.length; i++) for (let x = 1; x <= widths[i]!; x++) {
    const pixel = ((page.height - i * 2 - 2) * page.width + x) * 4;
    expected[pixel + 1] = expected[pixel + 2] = 0;
  }
  expect(renderDisplayListToBitmap(page, { scale: 1 }).data).toEqual(expected);
});
