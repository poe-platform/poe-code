import { expect, it, vi } from "vitest";
import { PdfMemoryBudget } from "../memory-budget.js";
import { decodePredictorChunks } from "./predictor-stream.js";

const parms = { Predictor: 12, Columns: 8 };

async function collect(chunks: AsyncIterable<Uint8Array>) {
  const bytes: number[] = [];
  for await (const chunk of chunks) bytes.push(...chunk);
  return bytes;
}

it("rejects predictor rows before pulling input", async () => {
  const next = vi.fn<() => Promise<IteratorResult<Uint8Array>>>()
    .mockResolvedValueOnce({ done: false, value: new Uint8Array(9) })
    .mockResolvedValue({ done: true, value: undefined });
  const input = { [Symbol.asyncIterator]: () => ({ next }) };
  const memoryBudget = new PdfMemoryBudget(1);
  await expect(collect(decodePredictorChunks(input, parms, { chunkBytes: 4, memoryBudget }))).rejects.toThrow("PDF working-memory");
  expect(next).not.toHaveBeenCalled();
  expect(memoryBudget.liveBytes).toBe(0);
});

it("decodes more bytes than the live budget under backpressure", async () => {
  const memoryBudget = new PdfMemoryBudget(24);
  async function* input() {
    for (let i = 0; i < 100; i++) yield Uint8Array.of(2, 1, 1, 1, 1, 1, 1, 1, 1);
  }
  const actual = await collect(decodePredictorChunks(input(), parms, { chunkBytes: 4, memoryBudget }));
  expect(actual).toEqual(Array.from({ length: 800 }, (_, i) => Math.floor(i / 8) + 1));
  expect(memoryBudget.liveBytes).toBe(0);
});

it("retains the suspended predictor's reservation and releases it on return", async () => {
  const memoryBudget = new PdfMemoryBudget(24);
  async function* input() { yield Uint8Array.of(0, 1, 2, 3, 4, 5, 6, 7, 8); }
  const first = decodePredictorChunks(input(), parms, { chunkBytes: 4, memoryBudget });
  expect((await first.next()).value).toEqual(Uint8Array.of(1, 2, 3, 4));
  try {
    await expect(collect(decodePredictorChunks(input(), parms, { chunkBytes: 4, memoryBudget }))).rejects.toThrow("PDF working-memory");
  } finally { await first.return(undefined); }
  expect(memoryBudget.liveBytes).toBe(0);
  expect(await collect(decodePredictorChunks(input(), parms, { chunkBytes: 4, memoryBudget }))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(memoryBudget.liveBytes).toBe(0);
});

it("releases predictor rows after cancellation and malformed input", async () => {
  for (const cancel of [true, false]) {
    const memoryBudget = new PdfMemoryBudget(24), controller = new AbortController();
    const failure = new Error("stop predictor");
    async function* input() {
      if (cancel) controller.abort(failure);
      yield Uint8Array.of(99, 1, 2, 3, 4, 5, 6, 7, 8);
    }
    const result = collect(decodePredictorChunks(input(), parms, { chunkBytes: 4, memoryBudget, signal: controller.signal }));
    if (cancel) await expect(result).rejects.toBe(failure);
    else await expect(result).rejects.toThrow("Invalid PNG row predictor");
    expect(memoryBudget.liveBytes).toBe(0);
  }
});
