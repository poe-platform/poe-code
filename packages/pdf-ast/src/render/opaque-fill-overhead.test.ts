import { expect, it } from "vitest";
import type { PdfDisplayList } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it.each([false, true])("converts an opaque solid paint once instead of blending every covered pixel (clip=%s)", clip => {
  const page: PdfDisplayList = {
    pageIndex: 0, rotation: 0, annotations: [], width: 64, height: 64,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x: 0, y: 0, width: 64, height: 64 }],
      ...(clip ? { clipPaths: [{ segments: [{ kind: "rect" as const, x: 0, y: 0, width: 64, height: 64 }], fillRule: "nonzero" as const }] } : {}),
      strokeWidth: 0, fillColor: { r: 0.2, g: 0.4, b: 0.8 }
    } }]
  };
  const round = Math.round;
  let conversions = 0;
  Math.round = value => { conversions++; return round(value); };
  let pixels: Uint8Array;
  try { pixels = renderDisplayListToBitmap(page, { scale: 1 }).data; }
  finally { Math.round = round; }
  expect(pixels).toEqual(Uint8Array.from({ length: 64 * 64 * 4 }, (_, i) => [51, 102, 204, 255][i % 4]!));
  expect(conversions).toBeLessThan(clip ? 256 : 64);
});

it.each([false, true])("retains partial coverage rounding (clip=%s)", clip => {
  const half = { kind: "rect" as const, x: 0.5, y: 0, width: 0.5, height: 1 };
  const page: PdfDisplayList = {
    pageIndex: 0, rotation: 0, annotations: [], width: 1, height: 1,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: clip ? [{ kind: "rect", x: 0, y: 0, width: 1, height: 1 }] : [half],
      ...(clip ? { clipPaths: [{ segments: [half], fillRule: "nonzero" as const }] } : {}),
      strokeWidth: 0, fillColor: { r: 0.2, g: 0.4, b: 0.8 }
    } }]
  };
  // Cairo keeps the fractional paint geometry; Splash snaps a lone thin rectangle.
  // Clip coverage is rounded to 128/255; path coverage remains exactly 1/2.
  expect([...renderDisplayListToBitmap(page, { scale: 1, cairoSolidColors: true }).data])
    .toEqual(clip ? [153, 178, 229, 255] : [153, 179, 230, 255]);
});
