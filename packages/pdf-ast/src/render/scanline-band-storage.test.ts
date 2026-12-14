import { expect, it } from "vitest";
import type { PdfDisplayList, PdfPathSegment } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it.each([false, true])("reuses active edge slots across sloped scanline bands (clip=%s)", clip => {
  const segments: PdfPathSegment[] = [{ kind: "move", x: 0, y: 0 }, { kind: "line", x: 16, y: 128 },
    { kind: "line", x: 16, y: 0 }, { kind: "close" }];
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 16, height: 128,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: clip ? [{ kind: "rect", x: 0, y: 0, width: 16, height: 128 }] : segments,
      clipPaths: clip ? [{ segments, fillRule: "nonzero" }] : undefined,
      strokeWidth: 0, fillColor: { r: 0, g: 0, b: 0 }
    } }] };
  const push = Array.prototype.push;
  let actual: Uint8Array, edgePushes = 0;
  Array.prototype.push = function (...values: unknown[]) {
    const value = values[0];
    if (value && typeof value === "object" && "x0" in value) edgePushes++;
    return push.apply(this, values);
  };
  try { actual = renderDisplayListToBitmap(page, { scale: 1 }).data; }
  finally { Array.prototype.push = push; }
  // Render each row independently to prevent sharing the active band between rows.
  const expected = new Uint8Array(16 * 128 * 4);
  for (let y = 0; y < 128; y++) {
    expected.set(renderDisplayListToBitmap({ ...page, height: 1, origin: [0, 127 - y] },
      { scale: 1 }).data, y * 16 * 4);
  }
  expect(actual).toEqual(expected);
  // Projection caches the outline once; subsequent bands reuse its slots.
  expect(edgePushes).toBeLessThan(16);
});
