import { expect, it } from "vitest";
import type { PdfDisplayList } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it("reuses the bounded fill edge queue between segments", () => {
  const page: PdfDisplayList = {
    pageIndex: 0, rotation: 0, annotations: [], width: 16, height: 16,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: Array.from({ length: 20 }, () => ({ kind: "rect" as const, x: 0, y: 0, width: 16, height: 16 })),
      strokeWidth: 0, fillColor: { r: 0, g: 0, b: 0 }
    } }]
  };
  const push = Array.prototype.push;
  let emptyEdgeQueues = 0;
  Array.prototype.push = function (...items: unknown[]) {
    if (this.length === 0 && items.length === 1 && items[0] && typeof items[0] === "object" && "x0" in items[0]) emptyEdgeQueues++;
    return push.apply(this, items);
  };
  let pixels: Uint8Array;
  try { pixels = renderDisplayListToBitmap(page, { scale: 1 }).data; }
  finally { Array.prototype.push = push; }
  expect(pixels).toEqual(Uint8Array.from({ length: 16 * 16 * 4 }, (_, i) => i % 4 === 3 ? 255 : 0));
  // The edge cache and active bands grow from empty; individual segments must
  // not discard and rebuild the pending queue's backing array.
  expect(emptyEdgeQueues).toBeLessThan(10);
});
