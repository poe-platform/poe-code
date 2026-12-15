import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { anonymousFileSystem } from "../../testing/fuse.js";
import {readFuseDirectory} from '@poe-code/safe-fs/runtime-core';
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { cosArray, cosDict, cosName, cosNumber, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { renderDisplayListToBitmap, type RenderToPngOptions } from "./raster.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";

async function fixture(rotation = 0) {
  const original = PdfDocument.create(), page = original.addPage();
  dictSet(page.pageDict, "MediaBox", cosArray([-5, -7, 32, 22].map(value => cosNumber(value))));
  dictSet(page.pageDict, "CropBox", cosArray([0, 0, 28, 18].map(value => cosNumber(value)))); dictSet(page.pageDict, "Rotate", cosNumber(rotation));
  page.drawText("Test", { x: 1, y: 9, size: 8 }); page.drawRect({ x: 5, y: 2, width: 7, height: 9, fill: { r: 0.2, g: 0.6, b: 0.9 } });
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", original.save());
  const source = await PdfFileSource.open(fs, "/input"), storage = { fs: fs, directory: "/scratch" };
  const document = await PdfRetainedDocument.open(source, storage); const retained = (await document.pages().next()).value!;
  return { page, retained, storage, async close() { await document.close(); await source.close(); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); } };
}
for (const backed of [false, true]) for (const rotation of [0, 90, 180, 270]) for (const options of [{ scale: 0.7 }, { dpiX: 90, dpiY: 47, useCropBox: true }, { scale: 1, cropRect: { x: 3, y: 2, width: 13, height: 11 }, transparent: true }, { scale: 1, cropRect: { x: -5, y: -4, width: 23, height: 19 }, transparent: true }, { scale: 1, cropRect: { x: -5, y: -4, width: 23, height: 19 }, useCropBox: true, background: { r: 0.2, g: 0.4, b: 0.6 } }] satisfies RenderToPngOptions[]) {
  it(`streams exact retained pixels across tile edges: backed=${backed}, rotation=${rotation}, ${JSON.stringify(options)}`, async () => {
    const f = await fixture(rotation); const expected = renderDisplayListToBitmap(f.page.evaluateDisplayList(), options);
    const imageStorage = backed ? new PagedStorage({ fs: f.storage.fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 1) : undefined;
    try {
      const image = await renderRetainedPagePixels(f.retained, f.storage, { ...options, tileSize: 8, chunkBytes: 31, ...(imageStorage ? { imageStorage } : {}) });
      expect([image.width, image.height]).toEqual([expected.width, expected.height]); const chunks = [];
      for await (const chunk of image.pixels) { expect(chunk.length).toBeLessThanOrEqual(31); chunks.push(chunk.slice()); await Promise.resolve(); }
      expect(new Uint8Array(Buffer.concat(chunks))).toEqual(expected.data);
    } finally { await imageStorage?.close(); await f.close(); }
  });
}

it("preserves deferred background blending when replaying stored page paints", async () => {
  const doc = PdfDocument.create(), page = doc.addPage([24, 24]);
  dictSet(page.pageDict, "Resources", cosDict({ ExtGState: cosDict({ Blend: cosDict({ BM: cosName("Difference"), ca: cosNumber(0.5) }) }) }));
  page.setRawContentStream(new TextEncoder().encode("2 2 20 20 re W n /Blend gs 1 0 0 rg 0 0 18 18 re f 0 0 1 rg 6 6 18 18 re f"));
  const expected = renderDisplayListToBitmap(page.evaluateDisplayList(), { scale: 1 });
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", doc.save());
  const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
  const document = await PdfRetainedDocument.open(source, storage), retained = (await document.pages().next()).value!;
  const imageStorage = new PagedStorage({ fs: fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 1);
  try {
    const image = await renderRetainedPagePixels(retained, storage, { scale: 1, tileSize: 8, imageStorage });
    const chunks = []; for await (const chunk of image.pixels) chunks.push(chunk);
    expect(new Uint8Array(Buffer.concat(chunks))).toEqual(expected.data);
  } finally { await imageStorage.close(); await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
it.each([false, true])("cleans staged pixels when the consumer returns and preserves cancellation identity (backed=%s)", async backed => {
  const f = await fixture(); const before = await readFuseDirectory(f.storage.fs,"/scratch");
  const controller = new AbortController(), reason = { reason: "stop pixels" };
  const imageStorage = backed ? new PagedStorage({ fs: f.storage.fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 1) : undefined;
  try {
    const image = await renderRetainedPagePixels(f.retained, f.storage, { scale: 1, tileSize: 8, chunkBytes: 32, signal: controller.signal, ...(imageStorage ? { imageStorage } : {}) });
    const stream = image.pixels[Symbol.asyncIterator](); await stream.next(); controller.abort(reason);
    await expect(stream.next()).rejects.toBe(reason); expect(await readFuseDirectory(f.storage.fs,"/scratch")).toEqual(before);
    const second = await renderRetainedPagePixels(f.retained, f.storage, { scale: 1, tileSize: 8, chunkBytes: 32, ...(imageStorage ? { imageStorage } : {}) });
    for await (const ignored of second.pixels) { void ignored; break; }
    expect(await readFuseDirectory(f.storage.fs,"/scratch")).toEqual(before);
  } finally { await imageStorage?.close(); await f.close(); }
});

it.each([32, 128])("streams with fixed driver scratch without a second pixel spool at %i pixels", async dimension => {
  const chunkBytes = 1024, tileSize = 16; let size = 0, written = 0, live = false, writing = false, reads = 0, peak = 0;
  const fs = anonymousFileSystem({
    create() { expect(live).toBe(false); live = true; return null; }, size: () => size,
    async write(_state, at, bytes) { expect(at).toBeGreaterThanOrEqual(0); expect(writing).toBe(false); writing = true; peak = Math.max(peak, bytes.buffer.byteLength); expect(bytes.every(value => value === 255)).toBe(true); await Promise.resolve(); size = Math.max(size, at + bytes.length); written += bytes.length; writing = false; },
    async read(_state, at, length) { reads++; expect(length).toBeLessThanOrEqual(chunkBytes); return new Uint8Array(Math.min(length, size - at)).fill(255); },
    async release() { live = false; }
  });
  const page = { async attributes() { return { mediaBox: [0, 0, dimension, dimension], rotation: 0 }; },
    async *evaluateSteps(_storage: unknown, options: { chunkBytes: number }) { expect(options.chunkBytes).toBe(chunkBytes); expect(writing).toBe(false); yield* []; } } as unknown as import("../retained-document.js").PdfRetainedPage;
  const image = await renderRetainedPagePixels(page, { fs, directory: "/external" }, { scale: 1, tileSize, chunkBytes, maxPixelWorkingBytes: tileSize * tileSize * 4 + chunkBytes * 6 });
  let total = 0;
  for await (const chunk of image.pixels) { expect(chunk.every(value => value === 255)).toBe(true); total += chunk.length;
    const before = reads; await Promise.resolve(); expect(reads).toBe(before); chunk.fill(0); }
  expect(reads).toBeLessThanOrEqual(dimension * dimension * 4 / chunkBytes);
  expect(total).toBe(dimension * dimension * 4); expect(size).toBe(0); expect(written).toBe(0); expect(peak).toBeLessThanOrEqual(chunkBytes); expect(live).toBe(false);
});

it("admits driver scratch before page access and preserves producer errors through cleanup", async () => {
  const f = await fixture(); const attributes = vi.spyOn(f.retained, "attributes");
  await expect(renderRetainedPagePixels(f.retained, f.storage, { maxPixelWorkingBytes: 1 })).rejects.toMatchObject({ code: "E_LIMIT" });
  expect(attributes).not.toHaveBeenCalled();
  await expect(renderRetainedPagePixels(f.retained, f.storage, { tileSize: 8, chunkBytes: 32, maxPixelWorkingBytes: 8 * 8 * 4 + 32 * 6 })).resolves.toMatchObject({ pixels: expect.anything() });
  const reason = { reason: "paint producer" };
  const page = { attributes: f.retained.attributes.bind(f.retained), async *evaluateSteps(_storage: unknown, options: { chunkBytes: number }) { expect(options.chunkBytes).toBe(65536); yield* []; throw reason; } } as unknown as import("../retained-document.js").PdfRetainedPage;
  const before = await readFuseDirectory(f.storage.fs,"/scratch");
  const image = await renderRetainedPagePixels(page, f.storage, { scale: 1, tileSize: 8 });
  await expect(image.pixels[Symbol.asyncIterator]().next()).rejects.toBe(reason);
  expect(await readFuseDirectory(f.storage.fs,"/scratch")).toEqual(before); await f.close();
});

it("does not store text paints suppressed in page backgrounds", async () => {
  const { StoredOperationsWriter } = await import("../content/stored-operations.js");
  const append = vi.spyOn(StoredOperationsWriter.prototype, "append");
  const f = await fixture();
  const imageStorage = new PagedStorage({ fs: f.storage.fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 1);
  try {
    const expected = renderDisplayListToBitmap(f.page.evaluateDisplayList(), { scale: 1, hideText: true });
    const image = await renderRetainedPagePixels(f.retained, f.storage, { scale: 1, hideText: true, tileSize: 8, imageStorage });
    const chunks = []; for await (const chunk of image.pixels) chunks.push(chunk);
    expect(new Uint8Array(Buffer.concat(chunks))).toEqual(expected.data);
    expect(append.mock.calls.some(([operation]) => operation.kind === "glyph" || operation.textSource)).toBe(false);
  } finally { append.mockRestore(); await imageStorage.close(); await f.close(); }
});

it("reduces a retained image once across page tiles", async () => {
  const doc = PdfDocument.create(), page = doc.addPage([16, 16]);
  const rgb = Uint8Array.from({ length: 80 * 80 * 3 }, (_, i) => i % 251);
  page.drawImage(doc.embedRgbImage(80, 80, rgb), { x: 0, y: 0, width: 16, height: 16 });
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", doc.save());
  const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
  const document = await PdfRetainedDocument.open(source, storage), retained = (await document.pages().next()).value!;
  const imageStorage = new PagedStorage({ fs: fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 1);
  const allocate = vi.spyOn(imageStorage, "allocate");
  try {
    const image = await renderRetainedPagePixels(retained, storage, { scale: 1, tileSize: 8, imageStorage });
    const chunks = []; for await (const chunk of image.pixels) chunks.push(chunk);
    expect(new Uint8Array(Buffer.concat(chunks))).toEqual(renderDisplayListToBitmap(page.evaluateDisplayList(), { scale: 1 }).data);
    expect(allocate.mock.calls.filter(([length]) => length === 40 * 40 * 4)).toHaveLength(0);
    expect(allocate.mock.calls.filter(([length]) => length === 20 * 20 * 4)).toHaveLength(1);
  } finally { await imageStorage.close(); await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each([false, true])("awaits cancelled evaluation cleanup before rejecting (backed=%s)", async backed => {
  const f = await fixture(), controller = new AbortController(), reason = { reason: "cancel evaluation" };
  const imageStorage = backed ? new PagedStorage({ fs: f.storage.fs, cwd: "/scratch", env: {}, signal: controller.signal }, 1) : undefined;
  let closed = false;
  const evaluate = vi.spyOn(f.retained, "evaluateSteps").mockImplementation(async function* () {
    try {
      controller.abort(reason);
      await new Promise<void>(resolve => setImmediate(resolve));
      yield* [];
    } finally {
      await new Promise<void>(resolve => setImmediate(resolve));
      closed = true;
      await Promise.reject(new Error("secondary cleanup failure"));
    }
  });
  try {
    const image = await renderRetainedPagePixels(f.retained, f.storage, { scale: 1, signal: controller.signal, ...(imageStorage ? { imageStorage } : {}) });
    await expect(image.pixels[Symbol.asyncIterator]().next()).rejects.toBe(reason);
    expect(closed).toBe(true);
  } finally { evaluate.mockRestore(); await imageStorage?.close(); await f.close(); }
});

it("admits pixel driver scratch to the shared budget before evaluating paints", async () => {
  const { PdfMemoryBudget } = await import("../memory-budget.js");
  const f = await fixture(), memoryBudget = new PdfMemoryBudget(1);
  const evaluate = vi.spyOn(f.retained, "evaluateSteps");
  try {
    const image = await renderRetainedPagePixels(f.retained, { ...f.storage, memoryBudget });
    await expect(image.pixels[Symbol.asyncIterator]().next()).rejects.toMatchObject({ code: "E_LIMIT" });
    expect(evaluate).not.toHaveBeenCalled(); expect(memoryBudget.liveBytes).toBe(0);
  } finally { evaluate.mockRestore(); await f.close(); }
});

it("rejects signed slice origins that cannot advance safely between bands", async () => {
  const f = await fixture();
  try {
    await expect(renderRetainedPagePixels(f.retained, f.storage, { cropRect: { x: -1e20, y: 0, width: 20, height: 20 } })).rejects.toThrow("Invalid retained raster dimensions");
  } finally { await f.close(); }
});
