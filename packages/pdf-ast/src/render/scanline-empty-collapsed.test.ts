import { expect, it } from "vitest";
import type { PdfDisplayList } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it("does not iterate absent collapsed contours for every painted row", () => {
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 4, height: 1024,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x: 0, y: 0, width: 4, height: 1024 }],
      strokeWidth: 0, fillColor: { r: 0, g: 0, b: 0 }
    } }] };
  const iterator = Array.prototype[Symbol.iterator];
  let emptyTraversals = 0;
  Array.prototype[Symbol.iterator] = function () {
    if (this.length === 0) emptyTraversals++;
    return iterator.call(this);
  };
  let actual: Uint8Array;
  try { actual = renderDisplayListToBitmap(page, { scale: 1 }).data; }
  finally { Array.prototype[Symbol.iterator] = iterator; }
  expect(actual).toEqual(Uint8Array.from({ length: 4 * 1024 * 4 }, (_, i) => i % 4 === 3 ? 255 : 0));
  expect(emptyTraversals).toBeLessThan(32);
});
