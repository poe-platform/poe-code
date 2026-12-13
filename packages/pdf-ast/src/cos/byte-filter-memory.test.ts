import { expect, it } from "vitest";
import { PdfMemoryBudget } from "../memory-budget.js";
import { decodePdfByteFilter } from "./byte-filter.js";

async function* input(bytes: Uint8Array) { yield bytes; }
async function collect(stream: AsyncIterable<Uint8Array>) {
  const result: number[] = [];
  for await (const chunk of stream) result.push(...chunk);
  return result;
}

it.each([
  ["hex", Uint8Array.of(52, 49, 52, 50), [65, 66]],
  ["ascii85", Uint8Array.of(122), [0, 0, 0, 0]],
  ["runlength", Uint8Array.of(255, 65, 128), [65, 65]],
  ["lzw", Uint8Array.of(32, 128), [65]],
] as const)("admits %s native state and streamed buffers before decoding", async (name, bytes, expected) => {
  const low = new PdfMemoryBudget(1);
  await expect(collect(decodePdfByteFilter(input(bytes), name, undefined, { chunkBytes: 2, memoryBudget: low }))).rejects.toThrow("PDF working-memory");
  expect(low.liveBytes).toBe(0);
  const memoryBudget = new PdfMemoryBudget(65536);
  expect(await collect(decodePdfByteFilter(input(bytes), name, undefined, { chunkBytes: 2, memoryBudget }))).toEqual(expected);
  expect(memoryBudget.liveBytes).toBe(0);
});

it("releases byte-codec state and partial output when upstream fails", async () => {
  const failure = new Error("stop byte decoding"), memoryBudget = new PdfMemoryBudget(65536);
  async function* broken() { yield Uint8Array.of(52, 49); throw failure; }
  await expect(collect(decodePdfByteFilter(broken(), "hex", undefined, { chunkBytes: 128, memoryBudget }))).rejects.toBe(failure);
  expect(memoryBudget.liveBytes).toBe(0);
});
