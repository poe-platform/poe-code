import assert from "node:assert/strict";
import test from "node:test";
import {RustLzwEncoder} from "./index.js";
import {byteCodecRuntime} from "./runtime.js";

test("native end codes survive bounded, owned Wasm chunks", () => {
  const vectors = [[254, 289, [241, 250, 128, 128]], [1528, 929, [225, 238, 64, 64]], [7152, 2337, [137, 248, 32, 32]]] as const;
  for (const [length, size, suffix] of vectors) for (const chunk of [1, 7, 257, 65536]) {
    const codec = new RustLzwEncoder(chunk), input = Buffer.from(Uint8Array.from({length}, (_, i) => i)), parts: Uint8Array[] = [];
    try {
      for (let at = 0; at < input.length; at += 17) parts.push(...codec.push(input.subarray(at, at + 17)));
      parts.push(...codec.push(new Uint8Array(), true));
      input.fill(0);
      assert.ok(parts.every(part => part.length <= chunk && part.buffer.byteLength === part.length));
      const output = Buffer.concat(parts);
      assert.equal(output.length, size);
      assert.deepEqual(Array.from(output.subarray(-4)), suffix);
      assert.throws(() => codec.push(new Uint8Array()).next(), /closed/);
    } finally {codec.close();}
  }
});

test("empty nonfinal input preserves a single clear code", () => {
  const codec = new RustLzwEncoder(1), parts: Uint8Array[] = [];
  try {
    parts.push(...codec.push(new Uint8Array()));
    parts.push(...codec.push(new Uint8Array()));
    parts.push(...codec.push(new Uint8Array(), true));
    assert.deepEqual(Buffer.concat(parts), Buffer.from([128, 64, 64]));
  } finally {codec.close();}
});

test("pending output survives Wasm memory growth and interleaved encoders", () => {
  const input = Uint8Array.from({length: 70000}, (_, i) => i), expectedCodec = new RustLzwEncoder();
  const expected = Buffer.concat([...expectedCodec.push(input, true)]);
  const codec = new RustLzwEncoder(7), parts: Uint8Array[] = [], steps = codec.push(input, true);
  try {
    const first = steps.next(); assert.equal(first.done, false); parts.push(first.value!);
    byteCodecRuntime().memory.grow(1);
    const other = new RustLzwEncoder();
    try {assert.deepEqual(Buffer.concat([...other.push(new Uint8Array(), true)]), Buffer.from([128, 64, 64]));}
    finally {other.close();}
    parts.push(...steps);
    assert.deepEqual(Buffer.concat(parts), expected);
  } finally {steps.return(undefined); codec.close();}
});

test("interrupted pushes retire the encoder and reject reentry", () => {
  const codec = new RustLzwEncoder(1), steps = codec.push(Uint8Array.from({length: 1000}, (_, i) => i));
  steps.next();
  assert.throws(() => codec.push(new Uint8Array()).next(), /active/);
  steps.return(undefined);
  codec.close();
  assert.throws(() => codec.push(new Uint8Array()).next(), /closed/);
});

test("closing a suspended output iterator prevents access to freed native state", () => {
  const codec = new RustLzwEncoder(1), steps = codec.push(Uint8Array.from({length: 1000}, (_, i) => i));
  steps.next(); codec.close();
  assert.throws(() => steps.next(), /closed/);
});

test("cancelled encoders release their native dictionaries and output buffers", () => {
  const input = Uint8Array.from({length: 1000}, (_, i) => i), memory = byteCodecRuntime().memory;
  const cancel = () => {const codec = new RustLzwEncoder(1), steps = codec.push(input); steps.next(); steps.return(undefined);};
  for (let i = 0; i < 10; i++) cancel();
  const warmed = memory.buffer.byteLength;
  for (let i = 0; i < 500; i++) cancel();
  assert.ok(memory.buffer.byteLength <= warmed + 2 * 65536);
});
