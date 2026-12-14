import { expect, it } from "vitest";
import type { PdfDisplayList, PdfPathSegment } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it("does not rescan horizontal edges in every resident band", () => {
  const segments: PdfPathSegment[] = [{ kind: "move", x: 1, y: 0 }];
  for (let x = 2; x <= 49; x++) segments.push({ kind: "line", x, y: 0 });
  segments.push({ kind: "line", x: 50, y: 128 });
  for (let x = 49; x >= 2; x--) segments.push({ kind: "line", x, y: 128 });
  segments.push({ kind: "close" });
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 52, height: 128,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments, strokeWidth: 0, fillColor: { r: 0, g: 0, b: 0 }
    } }] };
  const push = Array.prototype.push;
  let reads = 0;
  Array.prototype.push = function (...items: unknown[]) {
    return Reflect.apply(push, this, items.map(item => item && typeof item === "object" && "x0" in item && "y1" in item
      ? new Proxy(item, { get(target, key, receiver) {
        if (key === "y0") reads++;
        return Reflect.get(target, key, receiver);
      } }) : item));
  };
  let pixels: Uint8Array;
  try { pixels = renderDisplayListToBitmap(page, { scale: 1 }).data; }
  finally { Array.prototype.push = push; }
  const expected = new Uint8Array(52 * 128 * 4).fill(255);
  for (let py = 0; py < 128; py++) for (let px = 0; px < 52; px++) {
    let count = 0;
    for (const dy of [0.125, 0.375, 0.625, 0.875]) for (const dx of [0.125, 0.375, 0.625, 0.875]) {
      const shift = (128 - py - dy) / 128;
      if (px + dx >= 1 + shift && px + dx <= 49 + shift) count++;
    }
    expected.fill(Math.round((1 - count / 16) * 255), (py * 52 + px) * 4, (py * 52 + px) * 4 + 3);
  }
  expect(pixels).toEqual(expected);
  expect(reads).toBeLessThan(6000);
});
