import { expect, it, vi } from "vitest";
import { encodeJpeg } from "./raster.js";
import { encodeJpegChunks } from "./jpeg-stream.js";
const pixels = (length: number) => Uint8Array.from({ length }, (_, i) => i * 67 % 256);
for (const colorSpace of ["rgb", "cmyk"] as const) it.each([1, 40, 90, 100])(`preserves ${colorSpace} JPEG bytes at quality %i across fragmented and truncated input`, async quality => {
  for (const missing of [0, 1, 51, 800]) {
    const data = pixels(17 * 13 * 4 - missing); const expected = encodeJpeg({ width: 17, height: 13, data }, quality, colorSpace);
    async function* input() { for (let i = 0; i < data.length; i += 7) yield data.subarray(i, i + 7); }
    const output: number[] = [];
    for await (const bytes of encodeJpegChunks(17, 13, input(), { quality, colorSpace, chunkBytes: 19 })) { expect(bytes.buffer.byteLength).toBeLessThanOrEqual(19); output.push(...bytes); }
    expect(new Uint8Array(output)).toEqual(expected);
  }
});
it("admits working memory and dimensions before acquiring input", async () => {
  const acquire = vi.fn(() => ({ next: async () => ({ done: true as const, value: undefined }) })); const input = { [Symbol.asyncIterator]: acquire };
  await expect(async () => { for await (const ignored of encodeJpegChunks(512, 512, input, { maxWorkingBytes: 1 })) { /* Drain. */ } }).rejects.toThrow("limit");
  await expect(async () => { for await (const ignored of encodeJpegChunks(65536, 1, input)) { /* Drain. */ } }).rejects.toThrow("dimension");
  expect(acquire).not.toHaveBeenCalled();
});
it("owns emitted bytes and reads only one eight-row band under backpressure", async () => {
  const chunk = new Uint8Array(32 * 4).fill(255); let produced = 0; let closed = false;
  async function* input() { try { for (let y = 0; y < 1000; y++) { produced++; yield chunk; } } finally { closed = true; } }
  const output = encodeJpegChunks(32, 1000, input(), { chunkBytes: 64 }); const saved: { bytes: Uint8Array; copy: Uint8Array }[] = [];
  while (!produced) { const value = (await output.next()).value!; saved.push({ bytes: value, copy: value.slice() }); }
  expect(produced).toBe(8); const before = produced; await Promise.resolve(); expect(produced).toBe(before);
  chunk.fill(0); await output.next(); for (const { bytes, copy } of saved) expect(bytes).toEqual(copy);
  await output.return(); expect(closed).toBe(true);
});
it("closes stalled input when cancelled", async () => {
  const controller = new AbortController(); const reason = new Error("cancel jpeg encoding"); const returned = vi.fn(async () => ({ done: true as const, value: undefined }));
  const input = { [Symbol.asyncIterator]() { return { next() { controller.abort(reason); return new Promise<IteratorResult<Uint8Array>>(() => {}); }, return: returned }; } };
  await expect(async () => { for await (const ignored of encodeJpegChunks(1, 1, input, { signal: controller.signal })) { /* Drain. */ } }).rejects.toBe(reason);
  expect(returned).toHaveBeenCalledOnce();
});
it.each([16, 512])("encodes %i generated rows with fixed owned working storage", async height => {
  const width = 64; const row = new Uint8Array(width * 4).fill(255); let rows = 0; let emitted = 0;
  async function* input() { for (let y = 0; y < height; y++) { rows++; yield row; } }
  for await (const bytes of encodeJpegChunks(width, height, input(), { chunkBytes: 127, maxWorkingBytes: 65536 + 127 + width * 8 * 4 })) {
    expect(bytes.buffer.byteLength).toBeLessThanOrEqual(127); emitted += bytes.length;
    const before = rows; await Promise.resolve(); expect(rows).toBe(before);
  }
  expect(rows).toBe(height); expect(emitted).toBeGreaterThan(328);
});
it("rejects an output budget overflow and closes the producer", async () => {
  let closed = false;
  async function* input() { try { for (let i = 0; i < 32; i++) yield pixels(64 * 4); } finally { closed = true; } }
  await expect(async () => { for await (const ignored of encodeJpegChunks(64, 32, input(), { maxOutputBytes: 500 })) { /* Drain. */ } }).rejects.toThrow("limit");
  expect(closed).toBe(true);
});

it.each(["rgb", "gray", "cmyk"] as const)("preserves progressive %s coefficients across fragmented input and quality settings", async colorSpace => {
  const { decode } = await import("jpeg-js");
  for (const quality of [1, 40, 90, 100]) {
    const data = pixels(17 * 13 * 4);
    const expected = decode(encodeJpeg({ width: 17, height: 13, data }, quality, colorSpace));
    async function* input() { for (let i = 0; i < data.length; i += 7) yield data.subarray(i, i + 7); }
    const output: number[] = [];
    for await (const bytes of encodeJpegChunks(17, 13, input(), { quality, colorSpace, progressive: true, chunkBytes: 19 })) {
      expect(bytes.buffer.byteLength).toBeLessThanOrEqual(19); output.push(...bytes);
    }
    expect(decode(new Uint8Array(output))).toEqual(expected);
  }
});

it("admits progressive coefficients before consuming input and releases the host budget", async () => {
  const { PdfMemoryBudget } = await import("../memory-budget.js");
  const required = 17 * 8 * 4 + 19 + 65536 + 3 * 2 * 3 * 128;
  const acquire = vi.fn(async function* () { yield pixels(17 * 13 * 4); });
  const input = { [Symbol.asyncIterator]: acquire };
  for (const limits of [{ maxWorkingBytes: required - 1 }, { memoryBudget: new PdfMemoryBudget(required - 1) }]) {
    await expect(async () => { for await (const ignored of encodeJpegChunks(17, 13, input, { progressive: true, chunkBytes: 19, ...limits })) { void ignored; } }).rejects.toThrow("limit");
    expect(acquire).not.toHaveBeenCalled();
  }
  for (const stop of ["complete", "return", "output limit", "abort"]) {
    const memoryBudget = new PdfMemoryBudget(required), controller = new AbortController();
    const stream = encodeJpegChunks(17, 13, input, { progressive: true, chunkBytes: 19, maxWorkingBytes: required, memoryBudget, signal: controller.signal, maxOutputBytes: stop === "output limit" ? 500 : Infinity });
    await stream.next();
    expect(memoryBudget.liveBytes).toBe(required);
    if (stop === "return") await stream.return();
    else {
      if (stop === "abort") controller.abort(new Error("abort"));
      const drain = async () => { for await (const ignored of stream) { void ignored; } };
      if (stop === "complete") await drain();
      else await expect(drain()).rejects.toThrow(stop === "abort" ? "abort" : "limit");
    }
    expect(memoryBudget.liveBytes).toBe(0);
  }
});
