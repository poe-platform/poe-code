import assert from "node:assert/strict";
import test from "node:test";
import {RustByteDecoder, RustLzwEncoder, CodecStatus, CodecFormat} from "./index.js";
import {byteCodecRuntime} from "./runtime.js";

test("GIF phrases cross Wasm output windows without mixing MSB bit order", () => {
  // Independent 3-bit codes: clear=4, literal=1, next=6, end=5.
  const decoder = new RustByteDecoder(CodecFormat.Gif, 2), output = new Uint8Array(2);
  try {
    const first = decoder.push(Uint8Array.of(0x8c, 0x0b), output);
    assert.equal(first.status, CodecStatus.Output);
    assert.equal(first.written, 2);
    assert.deepEqual(output, Uint8Array.of(1, 1));
    const last = decoder.push(new Uint8Array(), output);
    assert.equal(last.status, CodecStatus.End);
    assert.equal(last.written, 1);
    assert.equal(output[0], 1);
  } finally {decoder.close();}
});

test("GIF rejects code sizes that cannot fit its byte alphabet", () => {
  for (const minimum of [-1, 2.5, 9, 12, 31, 255, NaN, Infinity]) {
    assert.throws(() => new RustByteDecoder(CodecFormat.Gif, minimum), /Invalid GIF LZW dictionary/);
  }
});

test("decoding writes only the available output and preserves a split phrase", () => {
  const input = new Uint8Array(65536).fill(65);
  const encoder = new RustLzwEncoder(), packed = Buffer.concat([...encoder.push(input, true)]);
  const decoder = new RustByteDecoder();
  try {
    const target = new Uint8Array(12).fill(255);
    const first = decoder.push(packed, target.subarray(1, 11));
    assert.equal(first.status, CodecStatus.Output);
    assert.equal(first.written, 10);
    assert.ok(first.read < packed.length);
    assert.deepEqual(target, Uint8Array.from([255, ...new Array(10).fill(65), 255]));
    byteCodecRuntime().memory.grow(1);
    const other = new RustByteDecoder();
    try {assert.equal(other.push(Uint8Array.from([128, 64, 64]), new Uint8Array()).status, CodecStatus.End);}
    finally {other.close();}
    let at = first.read, written = first.written;
    for (;;) {
      const output = new Uint8Array(Math.min(65536, input.length - written));
      const step = decoder.push(packed.subarray(at), output);
      assert.ok(output.subarray(0, step.written).every(byte => byte === 65));
      at += step.read; written += step.written;
      if (step.status === CodecStatus.End) break;
      assert.equal(step.status, CodecStatus.Output);
    }
    assert.equal(written, input.length);
    assert.deepEqual(decoder.push(packed, new Uint8Array()), {read: 0, written: 0, status: CodecStatus.End});
  } finally {decoder.close();}
  assert.throws(() => decoder.push(packed, new Uint8Array()), /closed/);
});

test("decoder handles split codes, malformed prefixes and trailing input", () => {
  const decoder = new RustByteDecoder(), output = new Uint8Array(8).fill(255);
  try {
    assert.deepEqual(decoder.push(Uint8Array.of(32), output), {read: 1, written: 0, status: CodecStatus.Input});
    assert.deepEqual(decoder.push(Uint8Array.of(255, 192), output), {read: 2, written: 1, status: CodecStatus.Invalid});
    assert.equal(output[0], 65); assert.equal(output[1], 255);
  } finally {decoder.close();}
  const empty = new RustByteDecoder();
  try {assert.deepEqual(empty.push(Uint8Array.of(128, 64, 64, 255), output), {read: 3, written: 0, status: CodecStatus.End});}
  finally {empty.close();}
});

test("closed decoders release fixed dictionary state", () => {
  const memory = byteCodecRuntime().memory;
  const decode = () => {
    const decoder = new RustByteDecoder();
    try {decoder.push(Uint8Array.of(32, 128), new Uint8Array(1));}
    finally {decoder.close(); decoder.close();}
  };
  for (let i = 0; i < 10; i++) decode();
  const warmed = memory.buffer.byteLength;
  for (let i = 0; i < 500; i++) decode();
  assert.ok(memory.buffer.byteLength <= warmed + 65536);
});


test("PackBits validates fragmented literals before writing and ignores no-op packets", () => {
  const decoder = new RustByteDecoder(CodecFormat.PackBits), output = new Uint8Array(3).fill(255);
  try {
    assert.deepEqual(decoder.push(Uint8Array.of(128, 2, 10, 20), output), {read: 4, written: 0, status: CodecStatus.Input});
    assert.deepEqual(output, Uint8Array.of(255, 255, 255));
    assert.deepEqual(decoder.push(Uint8Array.of(30, 255), output, true), {read: 1, written: 3, status: CodecStatus.Output});
    assert.deepEqual(output, Uint8Array.of(10, 20, 30));
    assert.deepEqual(decoder.push(Uint8Array.of(255), output, true), {read: 1, written: 0, status: CodecStatus.TruncatedRepeat});
  } finally {decoder.close();}
});


test("base decoding retains partial bytes before invalid padding across output windows", () => {
  const decoder = new RustByteDecoder(CodecFormat.Base64), output = new Uint8Array(1);
  try {
    const first = decoder.push(new TextEncoder().encode("Zm9vZh=="), output, true);
    assert.deepEqual(first, {read: 4, written: 1, status: CodecStatus.Output});
    assert.equal(output[0], 102);
    const second = decoder.push(new TextEncoder().encode("Zh=="), output, true);
    assert.deepEqual(second, {read: 0, written: 1, status: CodecStatus.Output});
    assert.equal(output[0], 111);
    const third = decoder.push(new TextEncoder().encode("Zh=="), output, true);
    assert.equal(third.status, CodecStatus.Output);
    assert.equal(third.read, 4);
    assert.equal(output[0], 111);
    assert.deepEqual(decoder.push(new Uint8Array(), output, true), {read: 0, written: 1, status: CodecStatus.Invalid});
    assert.equal(output[0], 102);
  } finally {decoder.close();}
});
