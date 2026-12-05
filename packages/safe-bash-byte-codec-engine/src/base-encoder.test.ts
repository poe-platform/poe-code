import assert from "node:assert/strict";
import test from "node:test";
import {RustByteCodec, CodecFormat, CodecStatus, encodeBase64} from "./index.js";
import {byteCodecRuntime} from "./runtime.js";

test("base encoding handles Wasm transfer limits, memory growth and interleaved codecs", () => {
  const input = Uint8Array.from({length: 131077}, (_, i) => i);
  const encoder = new RustByteCodec(CodecFormat.Base64, 0, true);
  const other = new RustByteCodec(CodecFormat.Base2Lsbf, 1, true);
  const parts: Uint8Array[] = [];
  let at = 0;
  try {
    for (;;) {
      const output = new Uint8Array(65538).fill(255);
      const step = encoder.push(input.subarray(at), output.subarray(1, -1), true);
      at += step.read;
      parts.push(output.slice(1, step.written + 1));
      assert.equal(output[0], 255);
      assert.equal(output.at(-1), 255);
      if (step.status === CodecStatus.End) break;
      assert.ok(step.read || step.written);
      assert.equal(other.push(Uint8Array.of(1), new Uint8Array(16)).written, 16);
      byteCodecRuntime().memory.grow(1);
    }
    assert.equal(at, input.length);
    assert.equal(Buffer.concat(parts).toString(), Buffer.from(input).toString("base64"));
  } finally {encoder.close(); other.close();}
  assert.throws(() => encoder.push(input, new Uint8Array()), /closed/);
});

test("base encoder rejects invalid widths and non-base formats before entering Wasm", () => {
  for (const width of [-1, 0.5, NaN, Infinity, true]) {
    assert.throws(() => new RustByteCodec(CodecFormat.Base64, width, true), /Invalid base encoding parameters/);
  }
  assert.throws(() => new RustByteCodec(CodecFormat.Gif, 8, true), /Invalid base encoding parameters/);
});

for (const length of [0, 1, 2, 3, 47, 48, 49, 65535, 65536, 65537, 131077]) {
  test(`Base64 text encoding preserves all bytes across ${length}-byte inputs`, () => {
    const bytes = Uint8Array.from({length: length + 2}, (_, i) => i * 197 + 11);
    const input = bytes.subarray(1, -1);
    assert.equal(encodeBase64(input), Buffer.from(input).toString("base64"));
    for (const width of [64, 70]) {
      const expected = Buffer.from(input).toString("base64");
      const lines = [];
      for (let at = 0; at < expected.length; at += width) lines.push(expected.slice(at, at + width));
      assert.equal(encodeBase64(input, width), lines.join("\n"));
    }
  });
}
