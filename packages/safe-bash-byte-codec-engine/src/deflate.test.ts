import assert from "node:assert/strict";
import {test} from "node:test";
import {crc32, gunzipSync, inflateRawSync, inflateSync} from "node:zlib";
import {RustDeflater} from "./deflate.js";

for (const [inputSize, outputSize, expected] of [[263, 17, 0xf3d3d3ed], [70000, 70000, 0x34928564]] as const) {
  test(`encodes all levels and wrappers through ${inputSize}/${outputSize} byte windows`, () => {
    const input = Uint8Array.from({length: 65537}, (_, i) => (i * 17 + Math.floor(i / 7)) % 251);
    let checksum = 0;
    for (const [bits, decode] of [[-15, inflateRawSync], [15, inflateSync], [31, gunzipSync]] as const) {
      for (let level = 0; level <= 9; level++) {
        const encoder = new RustDeflater(bits, level);
        const buffer = new Uint8Array(outputSize);
        const chunks: Uint8Array[] = [];
        let at = 0;
        try {
          for (;;) {
            const end = Math.min(input.length, at + inputSize);
            const step = encoder.push(input.subarray(at, end), buffer, end === input.length);
            at += step.read;
            chunks.push(buffer.slice(0, step.written));
            assert(step.read <= 65536 && step.written <= 65536);
            if (step.status === 1) break;
            assert.equal(step.status, 0, step.message);
            assert(step.read || step.written);
          }
          assert.equal(at, input.length);
          const encoded = Buffer.concat(chunks);
          checksum = crc32(encoded, checksum);
          assert.deepEqual(decode(encoded), Buffer.from(input));
        } finally { encoder.close(); }
      }
    }
    assert.equal(checksum, expected);
  });
}

test("validates options and buffers, closes safely, and finishes an empty final push", () => {
  for (const bits of [-16, -14, 0, 16, 30, 32, 47, NaN]) assert.throws(() => new RustDeflater(bits), RangeError);
  for (const level of [-2, 10, 1.5, NaN, Infinity]) assert.throws(() => new RustDeflater(15, level), RangeError);
  const encoder = new RustDeflater(15, -1);
  const output = new Uint8Array(32).fill(255);
  try {
    assert.throws(() => encoder.push(new Uint16Array() as unknown as Uint8Array, output), TypeError);
    assert.throws(() => encoder.push(new Uint8Array(), [] as unknown as Uint8Array), TypeError);
    const first = encoder.push(Buffer.from("hello hello hello"), output);
    assert.equal(first.read, 17);
    assert.deepEqual([...output.subarray(0, first.written)], [0x78, 0x9c]);
    const last = encoder.push(new Uint8Array(), output, true);
    assert.equal(last.status, 1);
    assert.deepEqual([...output.subarray(0, last.written)], [203, 72, 205, 201, 201, 87, 200, 64, 144, 0, 58, 46, 6, 125]);
    assert.equal(output[last.written], 255);
    const retained = output.slice();
    encoder.close();
    encoder.close();
    assert.throws(() => encoder.push(new Uint8Array(), output), /closed/);
    assert.deepEqual(output, retained);
  } finally { encoder.close(); }
});
