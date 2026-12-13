import { expect, it, vi } from "vitest";
import type { PdfPixelStorage, PdfStoredPath } from "../ast.js";
import { StoredPathWriter } from "../content/stored-path.js";
import { StoredOperationsWriter } from "../content/stored-operations.js";
import { renderOperationStreamWindow } from "./raster.js";

it.each([false, true])("advances stored paints and paths directly without async relays (stored path=%s)", async stored => {
  const bytes = new Uint8Array(65536);
  let end = 0;
  const storage: PdfPixelStorage = {
    allocate(length) { const at = end; end += length; return at; },
    async write(at, value) { bytes.set(value, at); },
    async read(at, length) { return bytes.subarray(at, at + length); }
  };
  let storedSegments: PdfStoredPath | undefined;
  if (stored) {
    const path = new StoredPathWriter(storage);
    path.append({ kind: "rect", x: 0, y: 0, width: 2, height: 2 });
    storedSegments = await path.finish();
  }
  const writer = new StoredOperationsWriter(storage);
  for (let i = 0; i < 64; i++) await writer.append({ kind: "path", value: {
    segments: stored ? [] : [{ kind: "rect", x: 0, y: 0, width: 2, height: 2 }], storedSegments,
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
