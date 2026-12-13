import { deflate, deflateRaw, gzip } from "pako";
import { expect, it } from "vitest";
import { PdfMemoryBudget } from "../memory-budget.js";
import { inflatePdfChunks } from "./flate-stream.js";

async function collect(stream: AsyncIterable<Uint8Array>) {
  const result: number[] = [];
  for await (const chunk of stream) result.push(...chunk);
  return Uint8Array.from(result);
}
async function* input(bytes: Uint8Array) { yield bytes; }

it("rejects Flate working buffers and succeeds with a raised allowance", async () => {
  const plain = new Uint8Array(5022).fill(65), compressed = deflate(plain);
  const small = new PdfMemoryBudget(2048);
  await expect(collect(inflatePdfChunks(input(compressed), { chunkBytes: 128, memoryBudget: small }))).rejects.toThrow("PDF working-memory");
  expect(small.liveBytes).toBe(0);
  const memoryBudget = new PdfMemoryBudget(65536);
  expect(await collect(inflatePdfChunks(input(compressed), { chunkBytes: 128, memoryBudget }))).toEqual(plain);
  expect(memoryBudget.liveBytes).toBe(0);
});

it("shares dynamic Huffman storage with suspended decoders", async () => {
  const plain = Uint8Array.from({ length: 10000 }, (_, i) => i % 19), compressed = deflate(plain);
  expect((compressed[2]! >>> 1) & 3).toBe(2);
  const memoryBudget = new PdfMemoryBudget(65536);
  const first = inflatePdfChunks(input(compressed), { chunkBytes: 128, memoryBudget });
  expect((await first.next()).value).toEqual(plain.slice(0, 128));
  try {
    await expect(collect(inflatePdfChunks(input(compressed), { chunkBytes: 128, memoryBudget }))).rejects.toThrow("PDF working-memory");
  } finally { await first.return(undefined); }
  expect(memoryBudget.liveBytes).toBe(0);
  expect(await collect(inflatePdfChunks(input(compressed), { chunkBytes: 128, memoryBudget }))).toEqual(plain);
  expect(memoryBudget.liveBytes).toBe(0);
});

it("releases Flate reservations when input fails or the consumer cancels", async () => {
  const compressed = deflate(new Uint8Array(10000).fill(65));
  const memoryBudget = new PdfMemoryBudget(65536), controller = new AbortController();
  const failure = new Error("stop inflate");
  async function* broken() { yield compressed.slice(0, 5); throw failure; }
  await expect(collect(inflatePdfChunks(broken(), { chunkBytes: 128, memoryBudget }))).rejects.toBe(failure);
  expect(memoryBudget.liveBytes).toBe(0);
  const stream = inflatePdfChunks(input(compressed), { chunkBytes: 128, memoryBudget, signal: controller.signal });
  await stream.next(); controller.abort(failure);
  await expect(stream.next()).rejects.toBe(failure);
  expect(memoryBudget.liveBytes).toBe(0);
});

for (const [format, compress] of [["raw", deflateRaw], ["gzip", gzip]] as const) {
  it(`charges ${format} decoder storage and frees it on cancellation`, async () => {
    const plain = new Uint8Array(5022).fill(65), compressed = compress(plain);
    const small = new PdfMemoryBudget(2048);
    await expect(collect(inflatePdfChunks(input(compressed), { chunkBytes: 128, memoryBudget: small }))).rejects.toThrow("PDF working-memory");
    expect(small.liveBytes).toBe(0);
    const memoryBudget = new PdfMemoryBudget(256 * 1024);
    expect(await collect(inflatePdfChunks(input(compressed), { chunkBytes: 128, memoryBudget }))).toEqual(plain);
    expect(memoryBudget.liveBytes).toBe(0);
    const controller = new AbortController(), failure = new Error("cancel compatibility decoder");
    const stream = inflatePdfChunks(input(compressed), { chunkBytes: 128, memoryBudget, signal: controller.signal });
    await stream.next();
    expect(memoryBudget.liveBytes).toBeGreaterThan(128);
    controller.abort(failure);
    await expect(stream.next()).rejects.toBe(failure);
    expect(memoryBudget.liveBytes).toBe(0);
  });
}
