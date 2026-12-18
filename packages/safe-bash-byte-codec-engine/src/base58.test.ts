import assert from "node:assert/strict";
import test from "node:test";
import { CodecFormat, CodecStatus, RustByteCodec } from "./index.js";

// Recorded from the integer/alphabet rules in GNU coreutils v9.11 src/basenc.c,
// base58_encode/base58_decode. No native reference tool is run by these tests.
const fixtures = [
  [[], ""], [[0], "1"], [[0, 0], "11"], [[1], "2"], [[0, 1], "12"],
  [[255], "5Q"], [[1, 0], "5R"], [[104, 101, 108, 108, 111], "Cn8eVZg"],
] as const;

function convert(input: Uint8Array, encode: boolean, chunkSize: number, window: number, parameter: number | boolean = encode ? 0 : false) {
  const codec = new RustByteCodec(CodecFormat.Base58, parameter, encode);
  const result: number[] = [];
  const buffer = new Uint8Array(window);
  try {
    for (let offset = 0; offset < input.length;) {
      const end = Math.min(input.length, offset + chunkSize);
      for (;;) {
        const step = codec.push(input.subarray(offset, end), buffer);
        offset += step.read;
        assert.equal(step.written, 0, "whole-number output is withheld until EOF");
        if (step.status === CodecStatus.Invalid) return { result, status: step.status };
        if (step.status === CodecStatus.Input) break;
      }
    }
    for (;;) {
      const step = codec.push(new Uint8Array(), buffer, true);
      result.push(...buffer.subarray(0, step.written));
      if (step.status === CodecStatus.End || step.status === CodecStatus.Invalid) return { result, status: step.status };
    }
  } finally { codec.close(); }
}

for (const [bytes, encoded] of fixtures) {
  for (const chunk of [1, 1024]) for (const window of [1, 3]) {
    test(`Base58 ${JSON.stringify(bytes)} chunk=${chunk} window=${window}`, () => {
      assert.deepEqual(convert(Uint8Array.from(bytes), true, chunk, window), {
        result: [...new TextEncoder().encode(encoded)], status: CodecStatus.End,
      });
      assert.deepEqual(convert(new TextEncoder().encode(encoded), false, chunk, window), {
        result: [...bytes], status: CodecStatus.End,
      });
    });
  }
}

for (const garbage of ["0", "O", "I", "l", " ", "\t", "\r", "\0", "!", "é"]) {
  for (const ignore of [false, true]) test(`Base58 garbage ${JSON.stringify(garbage)} ignore=${ignore}`, () => {
    assert.deepEqual(convert(new TextEncoder().encode(`1\n${garbage}2\n`), false, 1, 1, ignore), {
      result: ignore ? [0, 1] : [], status: ignore ? CodecStatus.End : CodecStatus.Invalid,
    });
  });
}

test("Base58 ignores LF and wraps only encoded output", () => {
  assert.deepEqual(convert(new TextEncoder().encode("\n1\n2\n"), false, 1, 1), {result: [0, 1], status: CodecStatus.End});
  for (const [wrap, expected] of [[0, "Cn8eVZg"], [1, "C\nn\n8\ne\nV\nZ\ng\n"], [3, "Cn8\neVZ\ng\n"], [7, "Cn8eVZg\n"]] as const) {
    assert.deepEqual(convert(new TextEncoder().encode("hello"), true, 1, 1, wrap), {
      result: [...new TextEncoder().encode(expected)], status: CodecStatus.End,
    });
  }
});

function budget() {
  return {
    live: 0, peak: 0, charges: [] as number[],
    reserve(bytes: number) {
      this.live += bytes;
      this.peak = Math.max(this.peak, this.live);
      this.charges.push(bytes);
      let live = true;
      return () => { assert.ok(live); live = false; this.live -= bytes; };
    },
  };
}

test("Base58 admits growth including replacement overlap and frees storage at EOF", () => {
  const memory = budget();
  const codec = new RustByteCodec(CodecFormat.Base58, 0, true, memory);
  const stateBytes = memory.live;
  const input = new Uint8Array(256).fill(255), output = new Uint8Array(1);
  let offset = 0;
  try {
    for (;;) {
      const step = codec.push(input.subarray(offset), output, true);
      offset += step.read;
      if (step.status === CodecStatus.End) break;
    }
    assert.equal(memory.live, stateBytes);
    assert.ok(memory.charges.length >= 3);
    const growth = memory.charges.slice(1);
    assert.equal(memory.peak, stateBytes + growth.at(-1)! + growth.at(-2)!);
    assert.ok(growth.at(-1)! <= Math.ceil(input.length / 100) * 138 + 1);
  } finally { codec.close(); }
  assert.equal(memory.live, 0);
});

for (const failure of ["denied", "abort", "invalid"] as const) test(`Base58 releases repeated ${failure} conversions`, () => {
  const memory = budget();
  for (let repeat = 0; repeat < 3; repeat++) {
    let growth = 0;
    const codec = new RustByteCodec(CodecFormat.Base58, failure === "invalid" ? false : 0, failure !== "invalid", {
      reserve(bytes) {
        if (failure === "denied" && ++growth === 3) throw new Error("growth denied");
        return memory.reserve(bytes);
      },
    });
    const input = failure === "invalid" ? new TextEncoder().encode("zzzz!") : new Uint8Array(256).fill(255);
    const output = new Uint8Array(1);
    let offset = 0, stopped = false;
    try {
      for (;;) {
        const step = codec.push(input.subarray(offset), output, true);
        offset += step.read;
        if (failure === "abort" && step.status === CodecStatus.Yield) { stopped = true; break; }
        if (step.status === CodecStatus.Invalid) { stopped = true; break; }
        assert.notEqual(step.status, CodecStatus.End);
      }
    } catch (error) {
      assert.equal(failure, "denied");
      assert.match(String(error), /growth denied/);
      assert.equal(memory.live, 0, "failed growth closes the codec immediately");
      stopped = true;
    } finally { codec.close(); }
    assert.ok(stopped);
    assert.equal(memory.live, 0);
  }
});
