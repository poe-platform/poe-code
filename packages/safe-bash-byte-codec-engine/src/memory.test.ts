import assert from "node:assert/strict";
import { test } from "node:test";
import { CodecFormat, CodecStatus, RustByteDecoder, RustInflater } from "./index.js";

function budget(maximum: number) {
  return {
    liveBytes: 0,
    reserve(bytes: number) {
      assert.ok(Number.isSafeInteger(bytes) && bytes > 0);
      if (bytes > maximum - this.liveBytes) throw new Error("working memory exhausted");
      this.liveBytes += bytes;
      return () => { this.liveBytes -= bytes; };
    },
  };
}

test("byte decoders reject unavailable working memory and release it on close", () => {
  const denied = budget(0);
  assert.throws(() => new RustByteDecoder(CodecFormat.Hex, 1, false, denied), /working memory exhausted/);
  assert.equal(denied.liveBytes, 0);
  const memory = budget(65536), codec = new RustByteDecoder(CodecFormat.Hex, 1, false, memory);
  assert.ok(memory.liveBytes > 0);
  const bytes = new Uint8Array(2);
  try {
    const result = codec.push(new TextEncoder().encode("4142>"), bytes, true);
    assert.equal(result.status, CodecStatus.End);
    assert.deepEqual(bytes, Uint8Array.of(65, 66));
  } finally { codec.close(); codec.close(); }
  assert.equal(memory.liveBytes, 0);
});

test("LZW dictionary storage shares its caller's live allowance", () => {
  const measuring = budget(65536), first = new RustByteDecoder(CodecFormat.Lzw, 1, false, measuring);
  const required = measuring.liveBytes;
  first.close();
  assert.ok(required > 4096 * 4);
  const memory = budget(required), codec = new RustByteDecoder(CodecFormat.Lzw, 1, false, memory);
  assert.throws(() => new RustByteDecoder(CodecFormat.Lzw, 1, false, memory), /working memory exhausted/);
  codec.close();
  const again = new RustByteDecoder(CodecFormat.Lzw, 1, false, memory);
  again.close();
  assert.equal(memory.liveBytes, 0);
});

test("inflate accounts its native history and tables before construction", () => {
  const denied = budget(2048);
  assert.throws(() => new RustInflater(-15, denied), /working memory exhausted/);
  assert.equal(denied.liveBytes, 0);
  const memory = budget(131072), codec = new RustInflater(-15, memory);
  assert.ok(memory.liveBytes > 32768);
  try {
    const output = new Uint8Array(1);
    const step = codec.push(Uint8Array.of(1, 1, 0, 254, 255, 65), output);
    assert.equal(step.status, 1);
    assert.deepEqual(output, Uint8Array.of(65));
  } finally { codec.close(); codec.close(); }
  assert.equal(memory.liveBytes, 0);
});

test("Base32hex admits exactly its fixed state and releases alias decoding memory", () => {
  const denied = budget(0);
  assert.throws(() => new RustByteDecoder(CodecFormat.Base32Hex, false, false, denied), /working memory exhausted/);
  assert.equal(denied.liveBytes, 0);
  const measuring = budget(65536);
  const first = new RustByteDecoder(CodecFormat.Base32Hex, false, false, measuring);
  const required = measuring.liveBytes;
  first.close();
  assert.equal(measuring.liveBytes, 0);
  const memory = budget(required);
  const codec = new RustByteDecoder(CodecFormat.Base32Hex, false, false, memory);
  try {
    assert.throws(() => new RustByteDecoder(CodecFormat.Base32Hex, false, false, memory), /working memory exhausted/);
    const output = new Uint8Array(1);
    const step = codec.push(new TextEncoder().encode("W0======"), output, true);
    assert.equal(step.status, CodecStatus.End);
    assert.deepEqual(output, Uint8Array.of(0xb0));
    assert.equal(memory.liveBytes, required);
  } finally { codec.close(); codec.close(); }
  assert.equal(memory.liveBytes, 0);
});
