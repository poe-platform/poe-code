import { describe, expect, it, vi } from "vitest";
import { crc32 } from "node:zlib";
import { readFileSync } from "node:fs";
import { applyPredictor } from "./filters.js";
import { decodePredictorChunks } from "./predictor-stream.js";

async function* pieces(bytes: Uint8Array) {
  const scratch = new Uint8Array(3);
  for (let i = 0; i < bytes.length; i += 3) {
    const slice = bytes.subarray(i, i + 3); scratch.set(slice); yield scratch.subarray(0, slice.length);
  }
}
async function collect(input: AsyncIterable<Uint8Array>) {
  const result: number[] = [];
  for await (const chunk of input) { expect(chunk.buffer.byteLength).toBeLessThanOrEqual(5); result.push(...chunk); }
  return Uint8Array.from(result);
}

describe("streaming PDF predictors", () => {
  for (const line of readFileSync(new URL("../../../safe-bash-byte-codec-engine/tests/fixtures/tiff-predictors.txt", import.meta.url), "utf8").trim().split("\n").filter(line => !line.startsWith("#"))) {
    it(`matches independent TIFF predictor rows: ${line}`, async () => {
      const [Colors, BitsPerComponent, Columns, checksum] = line.split(" ").map(Number) as [number, number, number, number];
      const parms = {Predictor: 2, Colors, BitsPerComponent, Columns};
      const rowBytes = Math.ceil(Colors * BitsPerComponent * Columns / 8);
      const row = Uint8Array.from({length: rowBytes}, (_, i) => i * 197 + 11);
      const input = new Uint8Array(rowBytes * 3 - 1);
      input.set(row); input.set(row, rowBytes); input.fill(255, rowBytes * 2);
      const before = crc32(input), chunks: Uint8Array[] = [];
      async function* source() { for (let at = 0; at < input.length; at += 4093) yield input.subarray(at, at + 4093); }
      for await (const chunk of decodePredictorChunks(source(), parms, {chunkBytes: 4096})) {
        expect(chunk.buffer.byteLength).toBeLessThanOrEqual(4096);
        chunks.push(chunk);
      }
      for (const decoded of [Buffer.concat(chunks), applyPredictor(input, parms)]) {
        expect(decoded.length).toBe(rowBytes * 2);
        expect(crc32(decoded.subarray(0, rowBytes))).toBe(checksum);
        expect(crc32(decoded.subarray(rowBytes))).toBe(checksum);
      }
      expect(crc32(input)).toBe(before);
    });
  }

  // Independent Python reconstruction; checksums from zlib.crc32.
  it.each([
    [1, 1, 19, 801832190],
    [3, 2, 7, 2835909432],
    [5, 4, 13, 901805923],
    [13, 8, 5003, 2674617601],
    [5, 16, 7001, 465729103],
    [32769, 8, 3, 2077443846],
    [65537, 8, 3, 1207037187],
  ])("matches independent PNG rows for %i components at %i bits and %i columns", async (Colors, BitsPerComponent, Columns, checksum) => {
    const parms = {Predictor: 15, Colors, BitsPerComponent, Columns};
    const rowBytes = Math.ceil(Colors * BitsPerComponent * Columns / 8);
    const input = new Uint8Array((rowBytes + 1) * 5 + rowBytes);
    for (let filter = 0; filter < 5; filter++) {
      const offset = filter * (rowBytes + 1);
      input[offset] = filter;
      for (let i = 0; i < rowBytes; i++) input[offset + i + 1] = i * 197 + filter * 31 + 11;
    }
    input[(rowBytes + 1) * 5] = 255; // An incomplete final row remains discarded.
    const originalChecksum = crc32(input), chunks: Uint8Array[] = [];
    async function* source() { for (let at = 0; at < input.length; at += 4093) yield input.subarray(at, at + 4093); }
    for await (const chunk of decodePredictorChunks(source(), parms, {chunkBytes: 4096})) {
      expect(chunk.length).toBeLessThanOrEqual(4096);
      chunks.push(chunk);
    }
    expect(crc32(Buffer.concat(chunks))).toBe(checksum);
    expect(crc32(applyPredictor(input, parms))).toBe(checksum);
    expect(crc32(input)).toBe(originalChecksum);
  });

  it.each([1, 2, 4, 8, 16])("matches packed and multicomponent TIFF rows at %i bits", async BitsPerComponent => {
    const parms = { Predictor: 2, Colors: 3, Columns: 7, BitsPerComponent };
    const size = Math.ceil(21 * BitsPerComponent / 8);
    const bytes = Uint8Array.from({ length: size * 4 + size - 1 }, (_, i) => i * 47 & 255);
    expect(await collect(decodePredictorChunks(pieces(bytes), parms, { chunkBytes: 5 }))).toEqual(applyPredictor(bytes, parms));
  });

  it.each([1, 2, 4, 8, 16])("matches all PNG predictors across %i-bit rows", async BitsPerComponent => {
    const parms = { Predictor: 15, Colors: 3, Columns: 7, BitsPerComponent };
    const size = Math.ceil(21 * BitsPerComponent / 8);
    const bytes = Uint8Array.from({ length: (size + 1) * 5 + 1 }, (_, i) => i * 47 & 255);
    for (let i = 0; i < 5; i++) bytes[i * (size + 1)] = i;
    expect(await collect(decodePredictorChunks(pieces(bytes), parms, { chunkBytes: 5 }))).toEqual(applyPredictor(bytes, parms));
  });

  it("admits intrinsic row storage before pulling input", async () => {
    const pull = vi.fn();
    async function* input() { pull(); yield new Uint8Array([0]); }
    await expect(collect(decodePredictorChunks(input(), { Predictor: 12, Columns: 1000000000 }, { maxRowBytes: 1024, chunkBytes: 5 }))).rejects.toMatchObject({ code: "E_LIMIT" });
    expect(pull).not.toHaveBeenCalled();
  });

  it("closes input on early return and preserves owned output", async () => {
    let closed = false;
    async function* input() { try { yield new Uint8Array([0, 1, 2, 3, 4, 0, 7, 8, 9, 10]); } finally { closed = true; } }
    const iterator = decodePredictorChunks(input(), { Predictor: 12, Columns: 4 }, { chunkBytes: 2 });
    const first = await iterator.next();
    const saved = first.value!.slice();
    await iterator.next(); await iterator.next();
    expect(first.value).toEqual(saved);
    await iterator.return(undefined);
    expect(closed).toBe(true);
  });
});
