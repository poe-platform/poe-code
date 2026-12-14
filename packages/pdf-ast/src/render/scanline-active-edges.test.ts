import { expect, it } from "vitest";
import type { PdfDisplayList, PdfPathSegment } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it.each([false, true])("rejects inactive resident edges once per four-row band (clip=%s)", clip => {
  const segments: PdfPathSegment[] = Array.from({ length: 32 }, (_, i) => ({
    kind: "rect", x: 1, y: i * 4, width: 2, height: 2
  }));
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 4, height: 128,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: clip ? [{ kind: "rect", x: 0, y: 0, width: 4, height: 128 }] : segments,
      ...(clip ? { clipPaths: [{ segments, fillRule: "nonzero" as const }] } : {}),
      strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }
    } }]
  };
  const original = Array.prototype[Symbol.iterator];
  let visits = 0;
  Array.prototype[Symbol.iterator] = function (this: unknown[]) {
    const source = original.call(this);
    const next = source.next.bind(source);
    source.next = () => {
      const result = next();
      if (!result.done && result.value && typeof result.value === "object" && "x0" in result.value && "y1" in result.value) visits++;
      return result;
    };
    return source;
  };
  let pixels: Uint8Array;
  try { pixels = renderDisplayListToBitmap(page, { scale: 1 }).data; }
  finally { Array.prototype[Symbol.iterator] = original; }
  const expected = new Uint8Array(4 * 128 * 4).fill(255);
  for (let y = 0; y < 128; y++) if (y % 4 >= 2) for (let x = 1; x < 3; x++) {
    expected[(y * 4 + x) * 4 + 1] = 0;
    expected[(y * 4 + x) * 4 + 2] = 0;
  }
  expect(pixels).toEqual(expected);
  // Resident band scans use their array directly; only projection traverses
  // the generic edge iterator. Repeated bands must not allocate iterator results.
  expect(visits).toBeLessThan(1000);
});

it.each([0.125, 0.375, 0.875, 3.125, 3.875])("keeps exact sample ties across band boundaries at y=%s", offset => {
  const segments: PdfPathSegment[] = Array.from({ length: 24 }, (_, i) => ({
    kind: "rect", x: 1, y: i * 4 + offset, width: 2, height: 2
  }));
  for (const clip of [false, true]) for (const fillRule of ["nonzero", "evenodd"] as const) {
    const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 4, height: 104,
      paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
        segments: clip ? [{ kind: "rect", x: 0, y: 0, width: 4, height: 104 }] : segments,
        ...(clip ? { clipPaths: [{ segments, fillRule }] } : {}),
        fillRule, strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }
      } }]
    };
    const expected = new Uint8Array(4 * 104 * 4).fill(255);
    for (let y = 0; y < 104; y++) {
      let rows = 0;
      for (const dy of [0.125, 0.375, 0.625, 0.875]) {
        for (let i = 0; i < 24; i++) {
          const top = 104 - (i * 4 + offset) - 2;
          if (y + dy >= top && y + dy < top + 2) rows++;
        }
      }
      for (let x = 1; x < 3; x++) {
        const value = clip ? 255 - Math.round(rows / 4 * 255) : Math.round((1 - rows / 4) * 255);
        expected[(y * 4 + x) * 4 + 1] = value;
        expected[(y * 4 + x) * 4 + 2] = value;
      }
    }
    expect(renderDisplayListToBitmap(page, { scale: 1 }).data).toEqual(expected);
  }
});
