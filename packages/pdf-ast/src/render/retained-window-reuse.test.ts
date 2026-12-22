import { retainedWindowScratch } from "./retained-window-scratch.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { afterEach, expect, it, vi } from "vitest";
import { cosDict, cosName, cosNumber, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import type { PdfRetainedPage } from "../retained-document.js";
import * as raster from "./raster.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";

afterEach(() => vi.restoreAllMocks());

function fixture() {
  const document = PdfDocument.create(), page = document.addPage([16, 35]);
  dictSet(page.pageDict, "Resources", cosDict({ ExtGState: cosDict({ Blend: cosDict({ BM: cosName("Difference"), ca: cosNumber(0.5) }) }) }));
  page.setRawContentStream(new TextEncoder().encode("q 2 1 11 32 re W n 1 0 0 rg 0 23 16 12 re f /Blend gs 0 0 1 rg 5 13 9 15 re f Q"));
  const display = page.evaluateDisplayList();
  const retained = {
    async attributes() { return { mediaBox: [0, 0, 16, 35], cropBox: [0, 0, 16, 35], rotation: 0 }; },
    async *evaluateSteps() { for (const operation of display.operations!) yield { operation, captured: false }; }
  } as unknown as PdfRetainedPage;
  const memoryBudget = new PdfMemoryBudget(10000);
  return { display, retained, storage: { fs: createMemoryFuseFileSystem(), directory: "/", memoryBudget } };
}

it.each([false, true])("reuses full bands, replaces the edge band and owns clipped output chunks (transparent=%s)", async transparent => {
  const { display, retained, storage } = fixture();
  const window = vi.spyOn(raster, "renderOperationStreamWindow");
  const options = { scale: 1, tileSize: 8, chunkBytes: 31, transparent };
  const image = await renderRetainedPagePixels(retained, storage, options);
  const chunks: Uint8Array[] = [];
  for await (const chunk of image.pixels) chunks.push(chunk);
  const tiles = await Promise.all(window.mock.results.map(result => result.value as ReturnType<typeof raster.renderOperationStreamWindow>));
  expect(window.mock.calls.map(([, , area]) => [area.width, area.height])).toEqual([...Array.from({ length: 8 }, () => [16, 4]), [16, 3]]);
  expect(new Set(tiles.slice(0, -1).map(tile => tile.data.buffer)).size).toBe(1);
  expect(tiles.at(-1)!.data.buffer).not.toBe(tiles[0]!.data.buffer);
  expect(new Uint8Array(Buffer.concat(chunks))).toEqual(raster.renderDisplayListToBitmap(display, options).data);
  expect(chunks.every(chunk => tiles.every(tile => chunk.buffer !== tile.data.buffer))).toBe(true);
  expect(new Set(chunks.map(chunk => chunk.buffer)).size).toBe(chunks.length);
  const untouched = chunks[1]!.slice(); chunks[0]!.fill(17);
  expect(chunks[1]).toEqual(untouched);
  expect(storage.memoryBudget.liveBytes).toBe(0);
});

it("isolates interleaved renders and discards cancelled scratch without changing accounting", async () => {
  const first = fixture(), second = fixture(), window = vi.spyOn(raster, "renderOperationStreamWindow");
  const controller = new AbortController(), reason = new Error("stop pixels");
  const options = { scale: 1, tileSize: 8, chunkBytes: 256 };
  const a = (await renderRetainedPagePixels(first.retained, first.storage, { ...options, signal: controller.signal })).pixels[Symbol.asyncIterator]();
  const b = (await renderRetainedPagePixels(second.retained, second.storage, { ...options, transparent: true })).pixels[Symbol.asyncIterator]();
  const a0 = (await a.next()).value!, before = a0.slice();
  const b0 = (await b.next()).value!;
  await a.next(); await b.next();
  expect(a0).toEqual(before);
  expect(a0.buffer).not.toBe(b0.buffer);
  const tiles = await Promise.all(window.mock.results.map(result => result.value as ReturnType<typeof raster.renderOperationStreamWindow>));
  expect(tiles[0]!.data.buffer).toBe(tiles[2]!.data.buffer);
  expect(tiles[1]!.data.buffer).toBe(tiles[3]!.data.buffer);
  expect(tiles[0]!.data.buffer).not.toBe(tiles[1]!.data.buffer);
  controller.abort(reason);
  await expect(a.next()).rejects.toBe(reason);
  expect(first.storage.memoryBudget.liveBytes).toBe(0);
  await b.return!();
  expect(second.storage.memoryBudget.liveBytes).toBe(0);
  const restarted = await renderRetainedPagePixels(first.retained, first.storage, options);
  const chunks: Uint8Array[] = [];
  for await (const chunk of restarted.pixels) chunks.push(chunk);
  const fresh = await window.mock.results[4]!.value as Awaited<ReturnType<typeof raster.renderOperationStreamWindow>>;
  expect(fresh.data.buffer).not.toBe(tiles[0]!.data.buffer);
  expect(new Uint8Array(Buffer.concat(chunks))).toEqual(raster.renderDisplayListToBitmap(first.display, options).data);
  expect(first.storage.memoryBudget.liveBytes).toBe(0);
});

it("matches row scratch as well as RGBA length, clears reused scratch and excludes overprint", async () => {
  const cache: raster.RetainedImageSamplerCache = {};
  retainedWindowScratch.set(cache, {});
  const page = { width: 16, height: 16 };
  async function* empty() { yield* []; }
  const options = { scale: 1, transparent: true };
  const first = await raster.renderOperationStreamWindow(page, empty, { x: 0, y: 0, width: 16, height: 4 }, options, cache);
  new Uint8Array(first.data.buffer).fill(255);
  const repeated = await raster.renderOperationStreamWindow(page, empty, { x: 0, y: 4, width: 16, height: 4 }, options, cache);
  expect(repeated.data).toBe(first.data);
  expect(new Uint8Array(repeated.data.buffer).every(value => value === 0)).toBe(true);
  const reshaped = await raster.renderOperationStreamWindow(page, empty, { x: 0, y: 0, width: 8, height: 8 }, options, cache);
  expect(reshaped.data.length).toBe(first.data.length);
  expect(reshaped.data.buffer).not.toBe(first.data.buffer);
  expect(reshaped.data.buffer.byteLength).toBe(8 * 8 * 4 + 8);
  const overprint = await raster.renderOperationStreamWindow(page, empty, { x: 0, y: 8, width: 8, height: 8 }, { ...options, overprint: true }, cache);
  expect(overprint.data.buffer).not.toBe(reshaped.data.buffer);
  expect(retainedWindowScratch.get(cache)!.rgba).toBe(reshaped.data);
});
