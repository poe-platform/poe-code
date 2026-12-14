import { expect, it, vi } from "vitest";
import type { PdfDisplayList } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";
import { CubicPoints } from "./cubic.js";

it("offers scalar curve traversal without allocating a point iterator result", () => {
  const curve = new CubicPoints().reset(0, 0, 1, 0, 2, 0.1, 3, 0);
  const points = [];
  while (curve.advance()) points.push([curve.x, curve.y]);
  expect(points).toEqual([[0, 0], [1.5, 0.05], [3, 0]]);
  expect(curve.advance()).toBe(false);
});

it("keeps scalar and iterable traversal in the same position with owned returned points", () => {
  const curve = new CubicPoints().reset(0, 0, 1, 0, 2, 0.1, 3, 0);
  const first = curve.next();
  expect(curve.advance()).toBe(true);
  expect([curve.x, curve.y]).toEqual([1.5, 0.05]);
  expect(curve.next()).toEqual({ done: false, value: [3, 0] });
  expect(first).toEqual({ done: false, value: [0, 0] });
  expect(curve.next().done).toBe(true);
  curve.reset(10, 20, 10, 40, 20, 40, 20, 20);
  expect(curve.advance()).toBe(true);
  expect([curve.x, curve.y]).toEqual([10, 20]);
  curve.return();
  expect(curve.advance()).toBe(false);
});

it("keeps pending subdivisions independent between interleaved scalar cursors", () => {
  const a = new CubicPoints().reset(0, 0, 0, 1000, 1000, 1000, 1000, 0);
  const b = new CubicPoints().reset(3, 4, 3, 1004, 1003, 1004, 1003, 4);
  const expectedA = Array.from(new CubicPoints().reset(0, 0, 0, 1000, 1000, 1000, 1000, 0));
  const expectedB = Array.from(new CubicPoints().reset(3, 4, 3, 1004, 1003, 1004, 1003, 4));
  for (let i = 0; i < expectedA.length; i++) {
    expect(a.advance()).toBe(true);
    expect(b.advance()).toBe(true);
    expect([a.x, a.y]).toEqual(expectedA[i]);
    expect([b.x, b.y]).toEqual(expectedB[i]);
  }
  expect(a.advance()).toBe(false);
  expect(b.advance()).toBe(false);
});

it("fills curves without constructing point iterator results", () => {
  const page: PdfDisplayList = { pageIndex: 0, width: 8, height: 8, rotation: 0,
    annotations: [], glyphs: [], paths: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "move", x: 1, y: 1 },
        { kind: "cubic", x1: 1, y1: 7, x2: 7, y2: 7, x: 7, y: 1 }, { kind: "close" }],
      fillColor: { r: 1, g: 0, b: 0 }, strokeWidth: 0
    } }] };
  const next = vi.spyOn(CubicPoints.prototype, "next");
  try {
    const image = renderDisplayListToBitmap(page, { scale: 1 });
    expect(image.data.some(channel => channel === 0)).toBe(true);
    expect(next).not.toHaveBeenCalled();
  } finally { next.mockRestore(); }
});
