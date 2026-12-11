import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { expect, it, vi } from "vitest";
import { trackAnonymousFiles } from "../../testing/fuse.js";
import { cosNumber, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import type { PdfRetainedPage } from "../retained-document.js";
import { renderDisplayListToBitmap } from "./raster.js";
import { renderRetainedPagePixels, type PdfRetainedPixelOptions } from "./retained-page-pixels.js";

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
  [1024, 128, 128, 0], [1025, 128, 128, 0],
  [2048, 256, 256, 0], [2049, 256, 256, 0],
  [129, 513, 16, 90], [129, 1025, 16, 90], [129, 2049, 16, 270]
])("reads pixel backing once at %ix%i with tile size %i and rotation %i", async (width, height, tileSize, rotation) => {
  const { display, retained } = pagePixels(width, height, rotation);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const live = trackAnonymousFiles(fs), read = vi.spyOn(fs, "read"), write = vi.spyOn(fs, "write");
  const chunkBytes = 65536;
  const options = { scale: 1, tileSize, chunkBytes, maxPixelWorkingBytes: tileSize * tileSize * 4 + chunkBytes * 13 };
  const image = await renderRetainedPagePixels(retained, { fs, directory: "/scratch" }, options);
  const chunks: Uint8Array[] = [];
  for await (const chunk of image.pixels) chunks.push(chunk);
  const expected = renderDisplayListToBitmap(display, options);
  expect([image.width, image.height]).toEqual([expected.width, expected.height]);
  expect(Buffer.compare(Buffer.concat(chunks), expected.data)).toBe(0);
  expect(live.size).toBe(0);
  expect(read.mock.calls.length).toBeLessThanOrEqual(Math.ceil(expected.data.length / chunkBytes));
  expect(read.mock.calls.reduce((sum, call) => sum + call[3], 0)).toBe(expected.data.length);
  expect((await Promise.all(read.mock.results.map(result => result.value))).reduce((sum, bytes) => sum + bytes.length, 0)).toBe(expected.data.length);
  expect(write.mock.calls.reduce((sum, call) => sum + call[3].length, 0)).toBe(expected.data.length);
  expect(write.mock.calls.every(call => call[3].buffer.byteLength <= chunkBytes)).toBe(true);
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

it("enforces staging quota and cleans up write/read failures", async () => {
  const { retained } = pagePixels(33, 29, 90);
  for (const failure of ["quota", "write", "read"] as const) {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    const live = trackAnonymousFiles(fs), reason = new Error(failure);
    if (failure !== "quota") vi.spyOn(fs, failure).mockRejectedValue(reason);
    const image = await renderRetainedPagePixels(retained, { fs, directory: "/scratch" }, {
      scale: 1, tileSize: 8, chunkBytes: 31, maxStagingBytes: failure === "quota" ? 33 * 29 * 4 - 1 : Infinity
    });
    const first = image.pixels[Symbol.asyncIterator]().next();
    if (failure === "quota") await expect(first).rejects.toMatchObject({ code: "E_LIMIT" });
    else await expect(first).rejects.toBe(reason);
    expect(live.size).toBe(0);
  }
});

it.each(["empty read", "oversized read", "zero write", "oversized write"])("rejects %s and retires the pixel spool", async failure => {
  const { retained } = pagePixels(9, 7, 0);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const live = trackAnonymousFiles(fs);
  if (failure === "empty read") vi.spyOn(fs, "read").mockResolvedValue(new Uint8Array());
  if (failure === "oversized read") vi.spyOn(fs, "read").mockImplementation(async (_ino, _fh, _at, length) => new Uint8Array(length + 1));
  if (failure === "zero write") vi.spyOn(fs, "write").mockResolvedValue(0);
  if (failure === "oversized write") vi.spyOn(fs, "write").mockImplementation(async (_ino, _fh, _at, bytes) => bytes.length + 1);
  const image = await renderRetainedPagePixels(retained, { fs, directory: "/scratch" }, { scale: 1, tileSize: 8, chunkBytes: 31 });
  await expect(image.pixels[Symbol.asyncIterator]().next()).rejects.toMatchObject({ code: failure === "empty read" ? "E_PARSE" : "E_CAPABILITY" });
  expect(live.size).toBe(0);
});

it.each(["read", "write"] as const)("preserves cancellation during pixel %s and releases storage", async operation => {
  const { retained } = pagePixels(9, 7, 270);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const live = trackAnonymousFiles(fs), controller = new AbortController(), reason = { reason: operation };
  vi.spyOn(fs, operation).mockImplementation(async () => { controller.abort(reason); throw reason; });
  const image = await renderRetainedPagePixels(retained, { fs, directory: "/scratch" }, { scale: 1, tileSize: 8, chunkBytes: 31, signal: controller.signal });
  expect(live.size).toBe(0);
  await expect(image.pixels[Symbol.asyncIterator]().next()).rejects.toBe(reason);
  expect(live.size).toBe(0);
});
