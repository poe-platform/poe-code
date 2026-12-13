import { expect, it, vi } from "vitest";
import type { PdfPixelStorage } from "../ast.js";
import { StoredOperationsWriter } from "../content/stored-operations.js";
import { renderOperationStreamWindow } from "./raster.js";

it("advances stored paints directly without relaying each through another async generator", async () => {
  const bytes = new Uint8Array(65536);
  let end = 0;
  const storage: PdfPixelStorage = {
    allocate(length) { const at = end; end += length; return at; },
    async write(at, value) { bytes.set(value, at); },
    async read(at, length) { return bytes.subarray(at, at + length); }
  };
  const writer = new StoredOperationsWriter(storage);
  for (let i = 0; i < 64; i++) await writer.append({ kind: "path", value: {
    segments: [{ kind: "rect", x: 0, y: 0, width: 2, height: 2 }],
    strokeWidth: 0, fillColor: { r: 1, g: 0, b: 0 }
  } });
  const prototype = Object.getPrototypeOf(Object.getPrototypeOf((async function* () {})()));
  const next = vi.spyOn(prototype, "next");
  let resumes: number;
  let pixels: Uint8Array;
  try {
    pixels = (await renderOperationStreamWindow({ width: 2, height: 2 }, writer.snapshot(),
      { x: 0, y: 0, width: 2, height: 2 }, { scale: 1 })).data;
    resumes = next.mock.calls.length;
  } finally { next.mockRestore(); }
  expect(pixels).toEqual(Uint8Array.from({ length: 16 }, (_, i) => i % 4 === 0 || i % 4 === 3 ? 255 : 0));
  expect(resumes).toBeLessThanOrEqual(66);
});
