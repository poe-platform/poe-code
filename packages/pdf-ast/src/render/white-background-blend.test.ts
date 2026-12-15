import { expect, it, vi } from "vitest";
import type { PdfDisplayList } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it("replaces fully covered opaque pixels without reading their RGB background", () => {
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 64, height: 64,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x: 0, y: 0, width: 64, height: 64 }],
      strokeWidth: 0, fillColor: { r: 0.2, g: 0.2, b: 0.2 }
    } }] };
  let reads = 0;
  vi.stubGlobal("Uint8Array", new Proxy(Uint8Array, { construct(target, args) {
    const array = Reflect.construct(target, args) as Uint8Array;
    if (array.length !== 64 * 64 * 4) return array;
    return new Proxy(array, { get(target, key) {
      if (typeof key === "string" && Number.isInteger(Number(key)) && Number(key) % 4 !== 3) reads++;
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
  } }));
  let pixels: Uint8Array;
  try { pixels = renderDisplayListToBitmap(page, { scale: 1 }).data; }
  finally { vi.unstubAllGlobals(); }
  expect(reads).toBe(0);
  expect(pixels.slice()).toEqual(Uint8Array.from({ length: 64 * 64 * 4 }, (_, i) => i % 4 === 3 ? 255 : 51));
});

it("reuses gray coverage colors over an opaque white background", () => {
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 64, height: 64,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x: 0, y: 0, width: 64, height: 64 }],
      strokeWidth: 0, fillColor: { r: 0.2, g: 0.2, b: 0.2 }, fillAlpha: 0.5
    } }] };
  const round = vi.spyOn(Math, "round");
  let pixels: Uint8Array, rounds: number;
  try {
    pixels = renderDisplayListToBitmap(page, { scale: 1 }).data;
    rounds = round.mock.calls.length;
  } finally { round.mockRestore(); }
  expect(pixels).toEqual(Uint8Array.from({ length: 64 * 64 * 4 }, (_, i) => i % 4 === 3 ? 255 : 153));
  expect(rounds).toBeLessThan(100);
});

// Fractional coverage uses Cairo geometry; Splash snaps isolated thin rectangles.
it.each([false, true])("keeps coverage results local to each paint (antialias=%s)", antialias => {
  const operations: NonNullable<PdfDisplayList["operations"]>[number][] = [];
  const expected = new Uint8Array(64 * 64 * 4).fill(255);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
    const gray = Math.round((x % 8) * 255 / 7) / 255, alpha = (y % 8) / 7;
    const width = 0.125 + (x % 4) / 4, height = 0.125 + (y % 4) / 4;
    operations.push({ kind: "path", value: {
      segments: [{ kind: "rect", x, y: 64 - y - height, width, height }],
      strokeWidth: 0, fillColor: { r: gray, g: gray, b: gray }, fillAlpha: alpha
    } });
    let count = 0;
    for (const dx of [0.125, 0.375, 0.625, 0.875]) for (const dy of [0.125, 0.375, 0.625, 0.875]) {
      if (dx <= width && dy < height) count++;
    }
    const a = (antialias ? count / 16 : count >= 8 ? 1 : 0) * alpha;
    const channel = Math.round((gray * a + (1 - a)) * 255);
    const at = (y * 64 + x) * 4;
    expected[at] = expected[at + 1] = expected[at + 2] = channel;
  }
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 64, height: 64,
    paths: [], glyphs: [], images: [], operations };
  expect(renderDisplayListToBitmap(page, { scale: 1, antialiasVector: antialias, cairoSolidColors: true }).data).toEqual(expected);
});
