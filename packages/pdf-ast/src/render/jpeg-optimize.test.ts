import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { decode } from "jpeg-js";
import { expect, it, vi } from "vitest";
import { encodeJpeg } from "./raster.js";
import { encodeJpegChunks } from "./jpeg-stream.js";

for (const colorSpace of ["rgb", "gray", "cmyk"] as const) it.each([false, true])(`optimizes ${colorSpace} with unchanged decoded samples (progressive=%s)`, async progressive => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const storage = { fs, directory: "/scratch" };
  for (const quality of [1, 90, 100]) {
    const width = 17, height = 13;
    const data = Uint8Array.from({ length: width * height * 4 - 7 }, (_, i) => i % 4 === 3 ? 255 : i * 67 % 256);
    const baseline = encodeJpeg({ width, height, data }, quality, colorSpace, 72, 96, progressive);
    const expected = encodeJpeg({ width, height, data }, quality, colorSpace, 72, 96, progressive, true);
    expect(decode(expected).data).toEqual(decode(baseline).data);
    async function* input() { for (let at = 0; at < data.length; at += 7) yield data.subarray(at, at + 7); }
    const output: number[] = [];
    for await (const bytes of encodeJpegChunks(width, height, input(), { quality, colorSpace, dpi: 72, dpiY: 96, optimize: true, progressive, storage, chunkBytes: 19 })) {
      expect(bytes.buffer.byteLength).toBeLessThanOrEqual(19); output.push(...bytes);
    }
    expect(Uint8Array.from(output)).toEqual(expected);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  }
});

it.each(["output", "cancel", "return"])("releases optimized JPEG staging on %s", async mode => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const controller = new AbortController(); let closed = false;
  async function* input() { try { yield new Uint8Array(32 * 24 * 4); } finally { closed = true; } }
  const output = encodeJpegChunks(32, 24, input(), { optimize: true, storage: { fs, directory: "/scratch" }, signal: controller.signal, ...(mode === "output" ? { maxOutputBytes: 150 } : {}) });
  await output.next();
  if (mode === "cancel") controller.abort(new Error("cancel encoding"));
  if (mode === "return") await output.return();
  else await expect(async () => { for await (const ignored of output) { /* Drain. */ } }).rejects.toThrow(mode === "cancel" ? "cancel encoding" : "limit");
  expect(closed).toBe(true);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("admits optimized working memory before acquiring input", async () => {
  const acquire = vi.fn(() => ({ next: async () => ({ done: true as const, value: undefined }) }));
  const input = { [Symbol.asyncIterator]: acquire };
  await expect(async () => { for await (const ignored of encodeJpegChunks(32, 24, input, { optimize: true, maxWorkingBytes: 1 })) { /* Drain. */ } }).rejects.toThrow("limit");
  expect(acquire).not.toHaveBeenCalled();
});
