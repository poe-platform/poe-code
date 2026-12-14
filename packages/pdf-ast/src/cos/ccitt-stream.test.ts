import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { decodeCcittFax } from "./filters.js";
import { decodeCcittFaxChunks } from "./ccitt.js";

function bits(value: string): Uint8Array {
  const bytes = new Uint8Array(Math.ceil(value.length / 8));
  for (let i = 0; i < value.length; i++) if (value[i] === "1") bytes[Math.floor(i / 8)]! |= 1 << (7 - i % 8);
  return bytes;
}
async function* pieces(bytes: Uint8Array) {
  const scratch = new Uint8Array(1);
  for (const byte of bytes) { scratch[0] = byte; yield scratch; }
}
async function collect(input: AsyncIterable<Uint8Array>) {
  const result: number[] = [];
  for await (const chunk of input) result.push(...chunk);
  return Uint8Array.from(result);
}

describe("streamed CCITT rows", () => {
  it.each([
    [0, "1011011", [240]], [0, "00110101000101", [0]],
    [-1, "1", [255]], [-1, "001101101111", [240, 240]],
    [-1, "00110110110001", [240, 255]],
    [-1, "00110110110111", [240, 248]], [-1, "00110110110101", [240, 224]],
  ] as const)("preserves Group %i mode sequence %s", async (K, encoded, expected) => {
    const bytes = bits(encoded);
    const parms = { K, Columns: 8, Rows: expected.length };
    expect(decodeCcittFax(bytes, parms)).toEqual(Uint8Array.from(expected));
    expect(await collect(decodeCcittFaxChunks(() => pieces(bytes), parms, { chunkBytes: 1 }))).toEqual(Uint8Array.from(expected));
  });

  it.each([0, 1])("reads Group 3 EOL fill and mixed row tags (K=%i)", async K => {
    const eol = "0000000000000001";
    const first = eol + (K ? "1" : "") + "1011011";
    const second = "000000000001" + (K ? "011" : "1011011");
    const bytes = bits(first + second);
    const parms = { K, EndOfLine: true, Columns: 8, Rows: 2 };
    expect(decodeCcittFax(bytes, parms)).toEqual(new Uint8Array([240, 240]));
    expect(await collect(decodeCcittFaxChunks(() => pieces(bytes), parms, { chunkBytes: 1 }))).toEqual(new Uint8Array([240, 240]));
  });

  it.each([false, true])("preserves polarity and padding for 11-column rows (BlackIs1=%s)", async BlackIs1 => {
    const bytes = bits("111");
    const parms = { K: -1, Columns: 11, Rows: 3, BlackIs1 };
    const expected = BlackIs1 ? [0, 0, 0, 0, 0, 0] : [255, 224, 255, 224, 255, 224];
    expect(await collect(decodeCcittFaxChunks(() => pieces(bytes), parms, { chunkBytes: 1 }))).toEqual(Uint8Array.from(expected));
  });

  it("decodes all rows without a declared Rows value", async () => {
    const bytes = new Uint8Array(40).fill(255);
    expect(await collect(decodeCcittFaxChunks(() => pieces(bytes), { K: -1, Columns: 8 }))).toEqual(new Uint8Array(320).fill(255));
  });

  it.each([false, undefined, true])("accepts optional EOL markers (EndOfLine=%s)", async EndOfLine => {
    for (const EncodedByteAlign of [false, true]) {
      for (const BlackIs1 of [false, true]) {
        // Alternating 4-white/4-black and 8-black rows, with EOL fill.
        const rows = ["1011011", "00110101000101", "1011011"];
        let encoded = "";
        for (const row of rows) {
          if (EncodedByteAlign) encoded = encoded.padEnd(Math.ceil(encoded.length / 8) * 8, "0");
          encoded += "0000000000000001" + row;
        }
        const bytes = bits(encoded);
        const parms = { Columns: 8, Rows: 3, EndOfLine, EncodedByteAlign, BlackIs1 };
        const expected = Uint8Array.from(BlackIs1 ? [15, 255, 15] : [240, 0, 240]);
        expect(decodeCcittFax(bytes, parms)).toEqual(expected);
        expect(await collect(decodeCcittFaxChunks(() => pieces(bytes), parms, { chunkBytes: 1 }))).toEqual(expected);
      }
    }
  });

  it.each([0, 4])("matches every checkerboard sample from libtiff Group 3 option %i", async option => {
    const bytes = readFileSync(new URL(`../fixtures/ccitt-t4-${option}.bin`, import.meta.url));
    const expected = Uint8Array.from({ length: 8192 }, (_, i) =>
      (Math.floor(i / 32 / 16) + Math.floor(i % 32 / 2)) % 2 ? 0 : 255);
    for (const EndOfLine of [false, undefined, true]) {
      const parms = { Columns: 256, Rows: 256, EndOfLine, EncodedByteAlign: option === 4 };
      expect(decodeCcittFax(bytes, parms)).toEqual(expected);
      async function* input() {
        for (let i = 0; i < bytes.length; i += 17) yield bytes.subarray(i, i + 17);
      }
      expect(await collect(decodeCcittFaxChunks(input, parms, {
        chunkBytes: 31, maxRowBytes: 32, maxDecodedBytes: 8192,
      }))).toEqual(expected);
    }
  });

  it("allows marked and unmarked rows in the same optional-EOL stream", async () => {
    const bytes = bits("1011011" + "000000000001" + "00110101000101" + "1011011");
    const parms = { Columns: 8, Rows: 3 };
    expect(decodeCcittFax(bytes, parms)).toEqual(Uint8Array.of(240, 0, 240));
    expect(await collect(decodeCcittFaxChunks(() => pieces(bytes), parms))).toEqual(Uint8Array.of(240, 0, 240));
  });

  it.each([false, true])("preserves optional-EOL row padding and unmarked runs (aligned=%s)", async EncodedByteAlign => {
    for (const marked of [false, true]) {
      let encoded = "";
      for (let row = 0; row < 3; row++) {
        if (EncodedByteAlign) encoded = encoded.padEnd(Math.ceil(encoded.length / 8) * 8, "0");
        encoded += (marked ? "000000000001" : "") + "101100011"; // white 4, black 7
      }
      const bytes = bits(encoded);
      const parms = { Columns: 11, Rows: 3, EncodedByteAlign };
      const expected = Uint8Array.of(240, 0, 240, 0, 240, 0);
      expect(decodeCcittFax(bytes, parms)).toEqual(expected);
      expect(await collect(decodeCcittFaxChunks(() => pieces(bytes), parms))).toEqual(expected);
    }
  });

  it.each([false, true])("ends Group 3 without a declared row count (RTC=%s)", async rtc => {
    const bytes = bits("0000000000011011011" + (rtc ? "000000000001".repeat(6) : ""));
    const parms = { Columns: 8 };
    expect(decodeCcittFax(bytes, parms)).toEqual(Uint8Array.of(240));
    expect(await collect(decodeCcittFaxChunks(() => pieces(bytes), parms))).toEqual(Uint8Array.of(240));
  });

  it.each([
    ["000000000001", false, 1],
    ["1011", false, 1],
    ["1011011", false, 2],
    ["1011011", true, 1],
    ["0000000000011011011000000000001", true, 2],
  ] as const)("rejects incomplete or missing required rows: %s", async (encoded, EndOfLine, Rows) => {
    const bytes = bits(encoded);
    const parms = { Columns: 8, Rows, EndOfLine };
    expect(() => decodeCcittFax(bytes, parms)).toThrow(/CCITT/);
    await expect(collect(decodeCcittFaxChunks(() => pieces(bytes), parms))).rejects.toThrow(/CCITT/);
  });

  it("admits packed row storage before pulling input", async () => {
    const open = vi.fn(() => pieces(new Uint8Array([255])));
    await expect(collect(decodeCcittFaxChunks(open, { K: -1, Columns: 8000000 }, { maxRowBytes: 16 }))).rejects.toMatchObject({ code: "E_LIMIT" });
    expect(open).not.toHaveBeenCalled();
  });

  it("bounds outstanding row allocation and input pulls under a slow consumer", async () => {
    let pulled = 0, closed = false;
    async function* input() { try { for (let i = 0; i < 10000; i++) { pulled++; yield new Uint8Array([255]); } } finally { closed = true; } }
    const allocations: number[] = [];
    const original = Uint8Array;
    vi.stubGlobal("Uint8Array", new Proxy(original, { construct(target, args) {
      const value = Reflect.construct(target, args) as Uint8Array;
      allocations.push(value.length); return value;
    } }));
    try {
      const iterator = decodeCcittFaxChunks(input, { K: -1, Columns: 800 }, { chunkBytes: 7, maxRowBytes: 100 });
      const first = await iterator.next();
      expect(first.value).toHaveLength(7);
      expect(pulled).toBe(1);
      expect(Math.max(...allocations)).toBeLessThanOrEqual(100);
      const saved = first.value!.slice();
      await iterator.next();
      expect(first.value).toEqual(saved);
      await iterator.return(undefined);
      expect(closed).toBe(true);
    } finally { vi.unstubAllGlobals(); }
  });

  it("charges decoded rows against the output budget", async () => {
    await expect(collect(decodeCcittFaxChunks(() => pieces(new Uint8Array([255])), { K: -1, Columns: 8 }, { maxDecodedBytes: 7 }))).rejects.toMatchObject({ code: "E_LIMIT" });
  });
  it("retains byte alignment between fax rows", async () => {
    const bytes = new Uint8Array([0x80, 0x80, 0x80]);
    expect(await collect(decodeCcittFaxChunks(() => pieces(bytes), { K: -1, Columns: 8, EncodedByteAlign: true }))).toEqual(new Uint8Array([255, 255, 255]));
  });

  it("cancels pending input and closes the active iterator", async () => {
    const controller = new AbortController();
    let ready!: () => void;
    const started = new Promise<void>(resolve => { ready = resolve; });
    const close = vi.fn(async () => { throw new Error("cleanup failure"); });
    const open = () => {
      return { [Symbol.asyncIterator]: () => ({
        next: () => { ready(); return new Promise<IteratorResult<Uint8Array>>(() => {}); }, return: close,
      }) };
    };
    const pending = collect(decodeCcittFaxChunks(open, { Columns: 8 }, { signal: controller.signal }));
    await started;
    controller.abort(new Error("stop fax"));
    await expect(pending).rejects.toThrow("stop fax");
    expect(close).toHaveBeenCalledOnce();
  });

});
