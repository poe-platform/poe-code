import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { afterEach, expect, it, vi } from "vitest";
import { trackAnonymousFiles } from "../../testing/fuse.js";
import { cosNumber, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import type { PdfRetainedPage } from "../retained-document.js";
import { encodeRetainedPng } from "./retained-png.js";
import { renderDisplayListToBitmap } from "./raster.js";
import * as raster from "./raster.js";
import { renderRetainedPagePixels, type PdfRetainedPixelOptions } from "./retained-page-pixels.js";

afterEach(() => vi.restoreAllMocks());

function pagePixels(width: number, height: number, rotation: number) {
  const document = PdfDocument.create(), page = document.addPage([width, height]);
  dictSet(page.pageDict, "Rotate", cosNumber(rotation));
  for (let x = 0; x < width; x += 53) page.drawRect({ x, y: x % height, width: 31, height: 27, fill: { r: (x % 7) / 7, g: 0.4, b: 0.8 } });
  const display = page.evaluateDisplayList();
  const retained = {
    async attributes() { return { mediaBox: [0, 0, width, height], cropBox: [0, 0, width, height], rotation }; },
    async *evaluateSteps() { for (const operation of display.operations!) yield { operation, captured: false }; }
  } as unknown as PdfRetainedPage;
  return { display, retained };
}

it.each([
  [1024, 128, 128, 0, 65536], [1025, 128, 128, 0, 65536],
  [2048, 256, 256, 0, 65536], [2049, 256, 256, 0, 65536],
  [129, 513, 16, 90, 65536], [129, 1025, 16, 90, 65536], [129, 2049, 16, 270, 65536],
  [129, 513, 512, 0, 65536],
  [1025, 9, 16, 180, 1024], [9, 1025, 16, 270, 1024]
])("streams pixels without backing I/O at %ix%i with tile size %i, rotation %i and chunks %i", async (width, height, tileSize, rotation, chunkBytes) => {
  const { display, retained } = pagePixels(width, height, rotation);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const live = trackAnonymousFiles(fs), read = vi.spyOn(fs, "read"), write = vi.spyOn(fs, "write");
  const window = vi.spyOn(raster, "renderOperationStreamWindow");
  const options = { scale: 1, tileSize, chunkBytes, maxPixelWorkingBytes: tileSize * tileSize * 4 + chunkBytes * 6 };
  const image = await renderRetainedPagePixels(retained, { fs, directory: "/scratch" }, options);
  const chunks: Uint8Array[] = [];
  for await (const chunk of image.pixels) chunks.push(chunk);
  const expected = renderDisplayListToBitmap(display, options);
  expect([image.width, image.height]).toEqual([expected.width, expected.height]);
  expect(Buffer.compare(Buffer.concat(chunks), expected.data)).toBe(0);
  expect(live.size).toBe(0);
  expect(read).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(chunks.every(chunk => chunk.buffer.byteLength <= chunkBytes)).toBe(true);
  expect(window.mock.calls.every(([, , window]) => window.width * window.height <= tileSize * tileSize)).toBe(true);
  // Unscaled output renders each source pixel once, even for very thin bands.
  expect(window.mock.calls.reduce((sum, [, , window]) => sum + window.width * window.height, 0)).toBe(width * height);
  expect(window.mock.calls.length).toBeLessThanOrEqual(4 * Math.ceil(width * height / (tileSize * tileSize)));
});

it("does not allocate a large-tile band beyond the output size", async () => {
  const { retained } = pagePixels(9, 7, 0);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const native = Uint8Array;
  vi.stubGlobal("Uint8Array", new Proxy(native, { construct(target, args) {
    if (typeof args[0] === "number" && args[0] > 65536) throw new Error("Oversized pixel scratch");
    return Reflect.construct(target, args);
  } }));
  try {
    const image = await renderRetainedPagePixels(retained, { fs, directory: "/scratch" }, { scale: 1, tileSize: 1000000 });
    let size = 0;
    for await (const chunk of image.pixels) size += chunk.length;
    expect(size).toBe(9 * 7 * 4);
  } finally { vi.unstubAllGlobals(); }
});

it.each([0, 90, 180, 270])("preserves cropped/resampled pixels with short borrowed reads and short writes at rotation %i", async rotation => {
  const { display, retained } = pagePixels(49, 37, rotation);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const live = trackAnonymousFiles(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs);
  const borrowed = new Uint8Array(11);
  vi.spyOn(fs, "read").mockImplementation(async (ino, fh, at, length, io) => {
    borrowed.fill(0);
    const bytes = await read(ino, fh, at, Math.min(length, borrowed.length), io);
    borrowed.set(bytes); return borrowed.subarray(0, bytes.length);
  });
  vi.spyOn(fs, "write").mockImplementation((ino, fh, at, bytes, io) => write(ino, fh, at, bytes.subarray(0, 7), io));
  for (const dpiY of [31, 119]) {
    const options: PdfRetainedPixelOptions = { dpiX: 72, dpiY, tileSize: 8, chunkBytes: 31, cropRect: { x: 3, y: 2, width: 23, height: 19 }, transparent: true };
    const expected = renderDisplayListToBitmap(display, options);
    const image = await renderRetainedPagePixels(retained, { fs, directory: "/scratch" }, { ...options, maxStagingBytes: expected.data.length });
    const chunks: Uint8Array[] = []; for await (const chunk of image.pixels) chunks.push(chunk);
    expect(Buffer.compare(Buffer.concat(chunks), expected.data)).toBe(0);
    expect(live.size).toBe(0);
  }
});

it("enforces PNG staging quota and cleans up write/read failures", async () => {
  const { retained } = pagePixels(33, 29, 90);
  for (const failure of ["quota", "write", "read"] as const) {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    const live = trackAnonymousFiles(fs), reason = new Error(failure);
    if (failure !== "quota") vi.spyOn(fs, failure).mockRejectedValue(reason);
    const image = await renderRetainedPagePixels(retained, { fs, directory: "/scratch" }, {
      scale: 1, tileSize: 8, chunkBytes: 31, maxStagingBytes: failure === "quota" ? 33 * 29 * 4 - 1 : Infinity
    });
    const first = encodeRetainedPng(image.width, image.height, image.pixels, { fs, directory: "/scratch" }, { chunkBytes: 31, maxStagingBytes: failure === "quota" ? 33 * 29 * 4 - 1 : Infinity }).next();
    if (failure === "quota") await expect(first).rejects.toMatchObject({ code: "E_LIMIT" });
    else await expect(first).rejects.toBe(reason);
    expect(live.size).toBe(0);
  }
});

it.each(["empty read", "oversized read", "zero write", "oversized write"])("rejects %s and retires PNG staging", async failure => {
  const { retained } = pagePixels(9, 7, 0);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const live = trackAnonymousFiles(fs);
  if (failure === "empty read") vi.spyOn(fs, "read").mockResolvedValue(new Uint8Array());
  if (failure === "oversized read") vi.spyOn(fs, "read").mockImplementation(async (_ino, _fh, _at, length) => new Uint8Array(length + 1));
  if (failure === "zero write") vi.spyOn(fs, "write").mockResolvedValue(0);
  if (failure === "oversized write") vi.spyOn(fs, "write").mockImplementation(async (_ino, _fh, _at, bytes) => bytes.length + 1);
  const image = await renderRetainedPagePixels(retained, { fs, directory: "/scratch" }, { scale: 1, tileSize: 8, chunkBytes: 31 });
  await expect(encodeRetainedPng(image.width, image.height, image.pixels, { fs, directory: "/scratch" }, { chunkBytes: 31 }).next()).rejects.toMatchObject({ code: failure === "empty read" ? "E_PARSE" : "E_CAPABILITY" });
  expect(live.size).toBe(0);
});

it.each(["read", "write"] as const)("preserves cancellation during PNG staging %s and releases storage", async operation => {
  const { retained } = pagePixels(9, 7, 270);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const live = trackAnonymousFiles(fs), controller = new AbortController(), reason = { reason: operation };
  vi.spyOn(fs, operation).mockImplementation(async () => { controller.abort(reason); throw reason; });
  const image = await renderRetainedPagePixels(retained, { fs, directory: "/scratch" }, { scale: 1, tileSize: 8, chunkBytes: 31, signal: controller.signal });
  expect(live.size).toBe(0);
  await expect(encodeRetainedPng(image.width, image.height, image.pixels, { fs, directory: "/scratch" }, { signal: controller.signal }).next()).rejects.toBe(reason);
  expect(live.size).toBe(0);
});

it("awaits each bulk write and stops before replaying more paints after cancellation", async () => {
  const { retained } = pagePixels(1025, 128, 0);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const live = trackAnonymousFiles(fs), controller = new AbortController(), reason = { reason: "bulk write" };
  const evaluate = vi.spyOn(retained, "evaluateSteps"), write = fs.write!.bind(fs);
  const writes = vi.spyOn(fs, "write").mockImplementation(async (...args) => {
    const replays = evaluate.mock.calls.length;
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(evaluate).toHaveBeenCalledTimes(replays);
    const count = await write(...args);
    controller.abort(reason);
    return count;
  });
  const image = await renderRetainedPagePixels(retained, { fs, directory: "/scratch" }, { scale: 1, signal: controller.signal });
  await expect(encodeRetainedPng(image.width, image.height, image.pixels, { fs, directory: "/scratch" }, { signal: controller.signal }).next()).rejects.toBe(reason);
  expect(writes).toHaveBeenCalledTimes(1);
  expect(writes.mock.calls[0]![3].length).toBeGreaterThan(32768);
  expect(live.size).toBe(0);
});

it("uses the admitted window area for full-width bands without doubling paint replays", async () => {
  const { retained } = pagePixels(1020, 1320, 0);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const window = vi.spyOn(raster, "renderOperationStreamWindow");
  const image = await renderRetainedPagePixels(retained, { fs, directory: "/scratch" }, {
    scale: 1, tileSize: 256, maxPixelWorkingBytes: 256 * 256 * 4 + 65536 * 6
  });
  for await (const bytes of image.pixels) expect(bytes.length).toBeLessThanOrEqual(65536);
  expect(window.mock.calls.length).toBeLessThanOrEqual(21);
  expect(window.mock.calls.every(([, , area]) => area.width * area.height <= 256 * 256)).toBe(true);
});

it("streams full-width raster windows directly within the existing pixel budget", async () => {
  const { display, retained } = pagePixels(1020, 1320, 0);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const window = vi.spyOn(raster, "renderOperationStreamWindow");
  const options = { scale: 1, tileSize: 1024, maxPixelWorkingBytes: 1024 * 1024 * 4 + 65536 * 6 };
  const image = await renderRetainedPagePixels(retained, { fs, directory: "/scratch" }, options);
  const chunks: Uint8Array[] = [];
  for await (const bytes of image.pixels) chunks.push(bytes);
  expect(window).toHaveBeenCalledTimes(2);
  expect(window.mock.calls.every(([, , area]) => area.width * area.height <= 1024 * 1024)).toBe(true);
  expect(Buffer.compare(Buffer.concat(chunks), renderDisplayListToBitmap(display, options).data)).toBe(0);
});
