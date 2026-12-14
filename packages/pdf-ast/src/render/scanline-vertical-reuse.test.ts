import { expect, it, vi } from "vitest";
import type { PdfDisplayList, PdfPathSegment } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it("keeps vertical coverage until a crossing changes", () => {
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 8, height: 128,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x: 1, y: 0, width: 6, height: 128 }],
      strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }
    } }] };
  const fill = vi.spyOn(Uint8Array.prototype, "fill");
  let pixels: Uint8Array, resets: number;
  try {
    pixels = renderDisplayListToBitmap(page, { scale: 1 }).data;
    resets = fill.mock.calls.filter(([value]) => value === 0).length;
  } finally { fill.mockRestore(); }
  const expected = new Uint8Array(8 * 128 * 4).fill(255);
  for (let y = 0; y < 128; y++) for (let x = 1; x < 7; x++) {
    expected[(y * 8 + x) * 4 + 1] = expected[(y * 8 + x) * 4 + 2] = 0;
  }
  expect(pixels).toEqual(expected);
  expect(resets).toBe(1);
});

it.each([0, 0.125, 0.375, 0.625, 0.875])("refreshes coverage when edges enter or leave at sample ties %s", offset => {
  const rectangles = [
    { x: 1.125, y: 0, width: 4, height: 40 },
    { x: 2.375, y: 8 + offset, width: 3, height: 16 },
    { x: 0.625, y: 30 + offset, width: 6, height: 4 }
  ];
  const segments: PdfPathSegment[] = rectangles.map(rect => ({ kind: "rect", ...rect }));
  // A diagonal entering after a long vertical span must end coverage reuse too.
  segments.push({ kind: "move", x: 0, y: 36 + offset },
    { kind: "line", x: 4, y: 44 + offset }, { kind: "line", x: 7, y: 36 + offset },
    { kind: "close" });
  for (const fillRule of ["evenodd", "nonzero"] as const) {
    const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 8, height: 48,
      paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
        segments, fillRule, strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }
      } }] };
    // Compare against the same geometry broken into single-row windows. This
    // independently prevents reuse across rows while retaining crossing ties.
    const expected = new Uint8Array(8 * 48 * 4);
    for (let y = 0; y < 48; y++) {
      const rowPage = { ...page, height: 1, origin: [0, 47 - y] as const };
      expected.set(renderDisplayListToBitmap(rowPage, { scale: 1 }).data, y * 8 * 4);
    }
    expect(renderDisplayListToBitmap(page, { scale: 1 }).data).toEqual(expected);
  }
});

it("accumulates vertical sample rows in one coverage pass", () => {
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 8, height: 128,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x: 1, y: 0, width: 6, height: 128 }],
      strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }
    } }] };
  let writes = 0;
  vi.stubGlobal("Uint8Array", new Proxy(Uint8Array, { construct(target, args) {
    const array = Reflect.construct(target, args) as Uint8Array;
    if (args[0] !== 7) return array;
    return new Proxy(array, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
      set(target, key, value) { writes++; return Reflect.set(target, key, value); }
    });
  } }));
  let pixels: Uint8Array;
  try { pixels = renderDisplayListToBitmap(page, { scale: 1 }).data; }
  finally { vi.unstubAllGlobals(); }
  expect(Array.from(pixels.subarray(4, 8))).toEqual([255, 0, 0, 255]);
  expect(writes).toBeLessThanOrEqual(7);
});

it("fills the fully covered interior of vertical intervals in bulk", () => {
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 128, height: 8,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x: 1.5, y: 0, width: 125, height: 8 }],
      strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }
    } }] };
  const fill = vi.spyOn(Uint8Array.prototype, "fill");
  let pixels: Uint8Array, bulk: number;
  try {
    pixels = renderDisplayListToBitmap(page, { scale: 1 }).data;
    bulk = fill.mock.calls.filter(([value]) => value === 16).length;
  } finally { fill.mockRestore(); }
  const expected = new Uint8Array(128 * 8 * 4).fill(255);
  for (let y = 0; y < 8; y++) for (let x = 1; x <= 126; x++) {
    const channel = x === 1 || x === 126 ? 128 : 0;
    expected[(y * 128 + x) * 4 + 1] = expected[(y * 128 + x) * 4 + 2] = channel;
  }
  expect(pixels).toEqual(expected);
  expect(bulk).toBe(1);
});

it.each([2, 2.25])("stops ordinary fill rows at the outline bottom %s", top => {
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 8, height: 8,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x: 1, y: 8 - top - 2, width: 6, height: 2 }],
      strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }
    } }] };
  const fill = vi.spyOn(Uint8Array.prototype, "fill");
  let pixels: Uint8Array, resets: number;
  try {
    pixels = renderDisplayListToBitmap(page, { scale: 1 }).data;
    resets = fill.mock.calls.filter(([value]) => value === 0).length;
  } finally { fill.mockRestore(); }
  const expected = new Uint8Array(8 * 8 * 4).fill(255);
  for (let y = 0; y < 8; y++) for (let x = 1; x < 7; x++) {
    const covered = [0.125, 0.375, 0.625, 0.875].filter(dy => y + dy >= top && y + dy < top + 2).length;
    expected[(y * 8 + x) * 4 + 1] = expected[(y * 8 + x) * 4 + 2] = Math.round(255 * (1 - covered / 4));
  }
  expect(pixels).toEqual(expected);
  expect(resets).toBe(Math.ceil(top + 2) - Math.floor(top));
});
