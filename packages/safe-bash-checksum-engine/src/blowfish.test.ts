import assert from "node:assert/strict";
import test from "node:test";
import {RustBlowfishCfb} from "./blowfish.js";
import {checksumRuntime} from "./runtime.js";

for (const feedback of [1, 8] as const) test(`CFB${feedback * 8} retains feedback across Wasm windows and interleaved streams`, () => {
  const key = Uint8Array.from({length: 56}, (_, i) => i), iv = new Uint8Array(8).fill(123);
  const input = Uint8Array.from({length: 131079}, (_, i) => i), bytes = new Uint8Array(input);
  const encode = new RustBlowfishCfb(key, iv, feedback), decode = new RustBlowfishCfb(key, iv, feedback, true);
  const wasm = checksumRuntime();
  const shared = () => new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536);
  try {
    assert.ok(shared().subarray(0, key.length).every(byte => byte === 0));
    assert.ok(shared().subarray(65528).every(byte => byte === 0));
    encode.transform(bytes);
    assert.notDeepEqual(bytes, input);
    assert.ok(shared().every(byte => byte === 0));
    wasm.memory.grow(1);
    for (let at = 0; at < bytes.length; at += 4097) decode.transform(bytes.subarray(at, at + 4097));
    assert.equal(Buffer.compare(bytes, input), 0);
    assert.deepEqual(key, Uint8Array.from({length: 56}, (_, i) => i));
    assert.deepEqual(iv, new Uint8Array(8).fill(123));
  } finally {encode.destroy(); decode.destroy();}
  encode.destroy();
  assert.throws(() => encode.transform(bytes), /destroyed/);
});

test("abandoned Blowfish sessions can release their bounded key schedules", () => {
  const wasm = checksumRuntime(), key = new Uint8Array(16), iv = new Uint8Array(8);
  for (let i = 0; i < 10; i++) new RustBlowfishCfb(key, iv).destroy();
  const warmed = wasm.memory.buffer.byteLength;
  for (let i = 0; i < 500; i++) new RustBlowfishCfb(key, iv).destroy();
  assert.ok(wasm.memory.buffer.byteLength <= warmed + 65536);
  for (const length of [0, 3, 57]) assert.throws(() => new RustBlowfishCfb(new Uint8Array(length), iv), /Invalid ODF Blowfish profile/);
  assert.throws(() => new RustBlowfishCfb(key, new Uint8Array(7)), /Invalid ODF Blowfish profile/);
});
