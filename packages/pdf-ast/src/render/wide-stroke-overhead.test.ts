import { expect, it, vi } from "vitest";
import type { PdfDisplayList } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it.each([1, 2, 4])("does not allocate stem-matching caches for a %s-pixel stroke", strokeWidth => {
  const page: PdfDisplayList = {
    pageIndex: 0, width: 16, height: 16, rotation: 0, annotations: [], paths: [], glyphs: [], images: [],
    operations: [{ kind: "path", value: {
      segments: [{ kind: "move", x: 2, y: 8 }, { kind: "line", x: 14, y: 8 }],
      strokeWidth, strokeColor: { r: 1, g: 0, b: 0 }
    } }]
  };
  const expected = renderDisplayListToBitmap(page, { scale: 1, thinLineMode: "solid" });
  const Native = Map;
  let caches = 0;
  vi.stubGlobal("Map", new Proxy(Native, { construct(target, args) {
    caches++;
    return Reflect.construct(target, args);
  } }));
  let actual;
  try { actual = renderDisplayListToBitmap(page, { scale: 1, thinLineMode: "none" }); }
  finally { vi.unstubAllGlobals(); }
  expect(actual.data).toEqual(expected.data);
  // Only the layer's image-clip cache is needed; both stroke axes are already
  // at least one pixel wide, so matching opposing stems cannot move them.
  expect(caches).toBe(1);
});
