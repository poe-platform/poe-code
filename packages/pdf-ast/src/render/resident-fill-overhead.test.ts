import { expect, it, vi } from "vitest";
import type { PdfDisplayList, PdfPaintOperation } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it("computes full-height vertical crossings once per four-row band", () => {
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 8, height: 128,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x: 0, y: 0, width: 8, height: 128 }],
      strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }
    } }] };
  const ceil = vi.spyOn(Math, "ceil");
  let pixels: Uint8Array, calls: number;
  try {
    pixels = renderDisplayListToBitmap(page, { scale: 1, cairoSolidColors: true }).data;
    calls = ceil.mock.calls.length;
  } finally { ceil.mockRestore(); }
  expect(pixels).toEqual(Uint8Array.from({ length: 8 * 128 * 4 }, (_, i) => i % 4 === 0 || i % 4 === 3 ? 255 : 0));
  expect(calls).toBeLessThan(60);
});

// Measure scanline work without Splash's separate rectangle-adjustment pass.
it("uses the known x coordinate for a full vertical band", () => {
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 8, height: 128,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x: 0, y: 0, width: 8, height: 128 }],
      strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }
    } }] };
  const push = Array.prototype.push;
  let reads = 0;
  Array.prototype.push = function (...values: unknown[]) {
    for (const value of values) {
      if (value && typeof value === "object" && "x1" in value && "y1" in value &&
          !Object.getOwnPropertyDescriptor(value, "x1")?.get) {
        const x1 = value.x1;
        Object.defineProperty(value, "x1", { configurable: true, get() { reads++; return x1; } });
      }
    }
    return push.apply(this, values);
  };
  let pixels: Uint8Array;
  try { pixels = renderDisplayListToBitmap(page, { scale: 1, cairoSolidColors: true }).data; }
  finally { Array.prototype.push = push; }
  expect(pixels).toEqual(Uint8Array.from({ length: 8 * 128 * 4 }, (_, i) => i % 4 === 0 || i % 4 === 3 ? 255 : 0));
  // Bounds and band selection read x1; interpolation must not read it again.
  expect(reads).toBeLessThan(14);
});

it("does not interpolate vertical crossings in a partial-height band", () => {
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 8, height: 8,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x: 1, y: 2.25, width: 6, height: 3.5 }],
      strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }
    } }] };
  const push = Array.prototype.push;
  let reads = 0;
  Array.prototype.push = function (...values: unknown[]) {
    for (const value of values) {
      if (value && typeof value === "object" && "x1" in value && "y1" in value &&
          !Object.getOwnPropertyDescriptor(value, "y1")?.get) {
        const y1 = value.y1;
        Object.defineProperty(value, "y1", { configurable: true, get() { reads++; return y1; } });
      }
    }
    return push.apply(this, values);
  };
  let pixels: Uint8Array;
  try { pixels = renderDisplayListToBitmap(page, { scale: 1, cairoSolidColors: true }).data; }
  finally { Array.prototype.push = push; }
  const expected = new Uint8Array(8 * 8 * 4).fill(255);
  for (let y = 2; y < 6; y++) for (let x = 1; x < 7; x++) {
    expected[(y * 8 + x) * 4 + 1] = expected[(y * 8 + x) * 4 + 2] = y === 2 || y === 5 ? 64 : 0;
  }
  expect(pixels).toEqual(expected);
  expect(reads).toBeLessThan(90);
});

it.each([true, false])("keeps collapsed and partial-band coverage local to its rows (AA=%s)", antialiasVector => {
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 8, height: 16,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [
        { kind: "rect", x: 0, y: 0, width: 4, height: 16 },
        { kind: "move", x: 6, y: 14.5 }, { kind: "line", x: 7, y: 14.5 }, { kind: "close" },
        { kind: "rect", x: 5, y: 3.25, width: 2, height: 3.5 }
      ],
      strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }
    } }] };
  const { data } = renderDisplayListToBitmap(page, { scale: 1, transparent: true, antialiasVector });
  const alpha = (x: number) => Array.from({ length: 16 }, (_, y) => data[(y * 8 + x) * 4 + 3]);
  expect(alpha(1)).toEqual(Array(16).fill(255));
  expect(alpha(6)).toEqual([0, antialiasVector ? 32 : 255, 0, 0, 0, 0, 0, 0, 0,
    antialiasVector ? 191 : 255, 255, 255, antialiasVector ? 191 : 255, 0, 0, 0]);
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
    pixels = renderDisplayListToBitmap(page, { scale: 1, cairoSolidColors: true }).data;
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
  try { pixels = renderDisplayListToBitmap(page, { scale: 1, cairoSolidColors: true }).data; }
  finally { Array.prototype[Symbol.iterator] = iterator; }
  expect(pixels).toEqual(Uint8Array.from({ length: 8 * 128 * 4 }, (_, i) => i % 4 === 0 || i % 4 === 3 ? 255 : 0));
  // Band selection and geometry traversal may iterate; the 512 subpixel rows must not.
  expect(edgeIterators).toBeLessThan(100);
});
