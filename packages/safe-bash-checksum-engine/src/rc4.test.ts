import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import test from "node:test";
import {createRc4State, xorRc4} from "./rc4.js";
import {checksumRuntime} from "./runtime.js";

test("RC4 matches independent native ciphertext across transfer and caller boundaries", () => {
  const key = Uint8Array.from({length: 32}, (_, i) => i * 17 + 3);
  const input = Uint8Array.from({length: 150003}, (_, i) => i * 197 + 11);
  for (const size of [257, 65279, 65280, 65281, 150003]) {
    const state = createRc4State(key), output = Buffer.from(input);
    for (let at = 0; at < output.length; at += size) xorRc4(output.subarray(at, at + size), state);
    // OpenSSL's legacy RC4 provider, using the same 32-byte key and input.
    assert.equal(createHash("sha256").update(output).digest("hex"), "3ab661191825b5e25833b03c85d4af989928f86aad8a8eb3248ef9916e7cb738");
    xorRc4(output, createRc4State(key));
    assert.deepEqual(output, Buffer.from(input));
  }
});

test("RC4 owns initialized keys and isolates interleaved states", () => {
  const key = Buffer.from("Key"), state = createRc4State(key), other = createRc4State(Buffer.from("Wiki"));
  key.fill(0);
  const first = Buffer.from("Plain"), last = Buffer.from("text"), middle = Buffer.from("pedia");
  xorRc4(first, state);
  xorRc4(middle, other);
  xorRc4(last, state);
  assert.equal(Buffer.concat([first, last]).toString("hex"), "bbf316e8d940af0ad3");
  assert.equal(middle.toString("hex"), "1021bf0420");
});

test("RC4 preserves legacy empty keys and ignores unused key bytes beyond 256", () => {
  const empty = new Uint8Array(32);
  xorRc4(empty, createRc4State(new Uint8Array()));
  assert.equal(Buffer.from(empty).toString("hex"), "fe0003070c0e171f282838443f566575869893b3c8def54a7ee649652aa0bfdf");
  const key = Uint8Array.from({length: 100003}, (_, i) => i * 17 + 3);
  assert.deepEqual(createRc4State(key), createRc4State(key.subarray(0, 256)));
});

test("RC4 clears shared Wasm scratch after initialization and transformation", () => {
  const wasm = checksumRuntime();
  const scratch = new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536);
  const state = createRc4State(Buffer.from("secret"));
  assert.ok(scratch.every(byte => byte === 0));
  xorRc4(new Uint8Array(70000).fill(37), state);
  assert.ok(scratch.every(byte => byte === 0));
  const before = {s: new Uint8Array(state.s), x: state.x, y: state.y};
  xorRc4(new Uint8Array(), state);
  assert.deepEqual(state, before);
});

test("short RC4 windows clear only their own payload and permutation", () => {
  const wasm = checksumRuntime();
  const scratch = new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536);
  scratch[1024] = 37;
  try {
    const state = createRc4State(Buffer.from("Key"));
    assert.equal(scratch[1024], 37);
    xorRc4(new Uint8Array(256), state);
    assert.equal(scratch[1024], 37);
    assert.ok(scratch.subarray(0, 256).every(byte => byte === 0));
    assert.ok(scratch.subarray(65280).every(byte => byte === 0));
  } finally { scratch.fill(0); }
});
