import { deflate } from "pako";
import { expect, it } from "vitest";
import { PdfMemoryArena, PdfMemoryBudget } from "../memory-budget.js";
import { decodeFlate } from "./filters.js";
import { inflatePdfChunks } from "./flate-stream.js";

async function collect(input: AsyncIterable<Uint8Array>) {
  const output: number[] = [];
  for await (const chunk of input) output.push(...chunk);
  return output;
}

it.each([false, true])("accepts native qpdf's zero-byte Flate convention (strict=%s)", async strict => {
  const bytes = new Uint8Array();
  expect(decodeFlate(bytes, undefined, 0, strict)).toEqual(bytes);
  const memoryBudget = new PdfMemoryBudget(0), arena = new PdfMemoryArena(memoryBudget);
  try {
    expect(decodeFlate(bytes, undefined, 0, strict, arena)).toEqual(bytes);
    expect(memoryBudget.liveBytes).toBe(0);
  } finally { arena.close(); }
  const streamingBudget = new PdfMemoryBudget(2);
  for (const emptyChunks of [0, 3]) {
    let closed = false;
    async function* input() {
      try { for (let i = 0; i < emptyChunks; i++) yield bytes; }
      finally { closed = true; }
    }
    expect(await collect(inflatePdfChunks(input(), {
      maxDecodedBytes: 0, rejectInvalidDistances: strict, memoryBudget: streamingBudget,
    }))).toEqual([]);
    expect(closed).toBe(true);
    expect(streamingBudget.liveBytes).toBe(0);
  }
});

it("keeps empty-zlib decoding and predictor validation", async () => {
  const encoded = deflate(new Uint8Array());
  expect(decodeFlate(encoded, undefined, 0, true)).toHaveLength(0);
  expect(await collect(inflatePdfChunks((async function* () { yield encoded; })(), { maxDecodedBytes: 0 }))).toEqual([]);
  expect(() => decodeFlate(new Uint8Array(), { Predictor: 16 })).toThrow("Unsupported PDF predictor");
});

it.each([[255], [120], [255, 255, 255], [120, 156, 7]].map(values => ({ values })))("still rejects nonempty invalid Flate bytes $values", async ({ values }) => {
  const bytes = Uint8Array.from(values), memoryBudget = new PdfMemoryBudget(1024 * 1024);
  const arena = new PdfMemoryArena(memoryBudget);
  try { expect(() => decodeFlate(bytes, undefined, Infinity, true, arena)).toThrow("Invalid FlateDecode"); }
  finally { arena.close(); }
  expect(memoryBudget.liveBytes).toBe(0);
  async function* input() { yield new Uint8Array(); yield bytes; }
  await expect(collect(inflatePdfChunks(input(), { memoryBudget }))).rejects.toThrow("Invalid FlateDecode");
  expect(memoryBudget.liveBytes).toBe(0);
});

it("preserves prefix admission and cancellation on empty input", async () => {
  for (const limit of [0, 1]) {
    const memoryBudget = new PdfMemoryBudget(limit);
    await expect(collect(inflatePdfChunks((async function* () {})(), { memoryBudget }))).rejects.toMatchObject({ code: "E_LIMIT" });
    expect(memoryBudget.liveBytes).toBe(0);
  }
  const controller = new AbortController(), reason = new Error("cancel empty stream");
  const memoryBudget = new PdfMemoryBudget(2);
  let closed = false;
  async function* input() {
    try { yield new Uint8Array(); controller.abort(reason); }
    finally { closed = true; }
  }
  await expect(collect(inflatePdfChunks(input(), { memoryBudget, signal: controller.signal }))).rejects.toBe(reason);
  expect(closed).toBe(true);
  expect(memoryBudget.liveBytes).toBe(0);
});
