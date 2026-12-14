import { expect, it, vi } from "vitest";
import type { PdfDisplayList } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it("blends gray paint over gray pixels with one channel calculation", () => {
  const page: PdfDisplayList = {
    pageIndex: 0, rotation: 0, annotations: [], width: 64, height: 64,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x: 0, y: 0, width: 64, height: 64 }],
      strokeWidth: 0, fillColor: { r: 0, g: 0, b: 0 }, fillAlpha: 0.5
    } }]
  };
  const round = vi.spyOn(Math, "round");
  let pixels: Uint8Array, rounds: number;
  try {
    pixels = renderDisplayListToBitmap(page, { scale: 1 }).data;
    rounds = round.mock.calls.length;
  } finally { round.mockRestore(); }
  expect(pixels).toEqual(Uint8Array.from({ length: 64 * 64 * 4 }, (_, i) => i % 4 === 3 ? 255 : 128));
  expect(rounds).toBeLessThan(64 * 64 + 100);
});

it.each([0, 0.2, 0.5, 1])("preserves exact gray compositing over every background level (paint=%s)", gray => {
  const operations: NonNullable<PdfDisplayList["operations"]>[number][] = [];
  const expected = new Uint8Array(256 * 16 * 4);
  for (let y = 0; y < 16; y++) for (let x = 0; x < 256; x++) {
    const background = { r: x / 255, g: (y % 2 ? 255 - x : x) / 255, b: x / 255 };
    const alpha = (y + 1) / 16;
    const segments = [{ kind: "rect" as const, x, y: 15 - y, width: 1, height: 1 }];
    operations.push({ kind: "path", value: { segments, strokeWidth: 0, fillColor: background } },
      { kind: "path", value: { segments, strokeWidth: 0, fillColor: { r: gray, g: gray, b: gray }, fillAlpha: alpha } });
    const at = (y * 256 + x) * 4;
    expected[at] = expected[at + 2] = Math.round((gray * alpha + background.r * (1 - alpha)) * 255);
    expected[at + 1] = Math.round((gray * alpha + background.g * (1 - alpha)) * 255);
    expected[at + 3] = 255;
  }
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 256, height: 16,
    paths: [], glyphs: [], images: [], operations };
  expect(renderDisplayListToBitmap(page, { scale: 1 }).data).toEqual(expected);
});
