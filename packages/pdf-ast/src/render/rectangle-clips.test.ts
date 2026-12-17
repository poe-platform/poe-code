import { expect, it } from "vitest";
import type { PdfClipPath, PdfDisplayList } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

// Screen-space rectangles. Sample the geometry independently of scan conversion,
// including the renderer's inclusive x and half-open y crossing conventions.
const rectangles = [
  [-1, -1, 9, 9], [0, 0, 8, 8], [0.125, 0.125, 3.125, 6.875],
  [1.375, 2.625, 6.875, 7.125], [2.375, 1.125, 2.625, 1.375],
  [2.125, 1, 2.125, 7], [2, 3.125, 6, 3.125],
  [-3, 2, -1, 7], [9, 2, 11, 7], [2, -3, 6, -1], [2, 9, 6, 11],
  [-0.125, -0.125, 0.125, 0.125], [7.875, 7.875, 8.125, 8.125],
  [0.125 - Number.EPSILON, 1.375, 6.875 + Number.EPSILON * 4, 7.625]
] as const;

it.each(["nonzero", "evenodd"] as const)("preserves exact rectangular clip samples and intersections for %s", fillRule => {
  for (const reversed of [false, true]) for (const intersect of [false, true]) for (const rect of rectangles) {
    const selected = intersect ? [rectangles[3], rect] : [rect];
    const clips: PdfClipPath[] = selected.map(([left, top, right, bottom]) => ({
      fillRule,
      segments: [{ kind: "rect", x: reversed ? right : left, y: 8 - bottom,
        width: reversed ? left - right : right - left, height: bottom - top }]
    }));
    const path = { segments: [{ kind: "rect" as const, x: 0, y: 0, width: 8, height: 8 }],
      strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }, clipPaths: clips };
    const list: PdfDisplayList = { pageIndex: 0, width: 8, height: 8, rotation: 0,
      glyphs: [], images: [], annotations: [], paths: [path] };
    const actual = renderDisplayListToBitmap(list, { scale: 1, transparent: true });
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      let alpha = 255;
      for (const [left, top, right, bottom] of selected) {
        let samples = 0;
        for (const dy of [0.125, 0.375, 0.625, 0.875]) for (const dx of [0.125, 0.375, 0.625, 0.875]) {
          if (x + dx >= left && x + dx <= right && y + dy >= top && y + dy < bottom) samples++;
        }
        alpha = Math.round(alpha * Math.round(samples / 16 * 255) / 255);
      }
      expect(actual.data[(y * 8 + x) * 4 + 3], JSON.stringify({ rect, reversed, intersect, x, y })).toBe(alpha);
    }
  }
});

it("preserves empty coverage for non-finite vertical clip crossings", () => {
  const path = { segments: [{ kind: "rect" as const, x: 0, y: 0, width: 8, height: 8 }],
    strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }, clipPaths: [{ fillRule: "nonzero" as const,
      segments: [{ kind: "move" as const, x: 1, y: -Infinity },
        { kind: "line" as const, x: 6, y: -Infinity }, { kind: "line" as const, x: 6, y: Infinity },
        { kind: "line" as const, x: 1, y: Infinity }, { kind: "close" as const }] }] };
  const list: PdfDisplayList = { pageIndex: 0, width: 8, height: 8, rotation: 0,
    glyphs: [], images: [], annotations: [], paths: [path] };
  const actual = renderDisplayListToBitmap(list, { scale: 1, transparent: true });
  for (let offset = 3; offset < actual.data.length; offset += 4) expect(actual.data[offset]).toBe(0);
});

it.each([false, true])("keeps image clip coverage separate from vector masks (image first: %s)", imageFirst => {
  const clipPaths: PdfClipPath[] = [{ fillRule: "nonzero", segments: [
    { kind: "rect", x: 0, y: 0.9, width: 8, height: 7.1 }
  ] }];
  const image = { name: "red", width: 1, height: 1, bitsPerComponent: 8, colorSpace: "DeviceRGB",
    matrix: [8, 0, 0, 8, 0, 0] as const, decodedRgba: new Uint8Array([255, 0, 0, 255]), clipPaths };
  const path = { segments: [{ kind: "rect" as const, x: 0, y: 0, width: 8, height: 8 }],
    strokeWidth: 0, fillColor: { r: 0, g: 0, b: 1 }, clipPaths };
  const imagePaint = { kind: "image" as const, value: image }, pathPaint = { kind: "path" as const, value: path };
  const list: PdfDisplayList = { pageIndex: 0, width: 8, height: 8, rotation: 0,
    glyphs: [], images: [image], annotations: [], paths: [path],
    operations: imageFirst ? [imagePaint, pathPaint] : [pathPaint, imagePaint] };
  const actual = renderDisplayListToBitmap(list, { scale: 1, splashImageSampling: true });
  expect(Array.from(actual.data.subarray(7 * 8 * 4, 7 * 8 * 4 + 4))).toEqual([255, 0, 0, 255]);
  expect(Array.from(actual.data.subarray(0, 4))).toEqual(imageFirst ? [0, 0, 255, 255] : [255, 0, 0, 255]);
});
