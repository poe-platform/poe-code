import assert from "node:assert/strict";
import {createCipheriv} from "node:crypto";
import test from "node:test";
import {RustAes} from "./aes.js";
import {RustHash} from "./hash.js";

for (const size of [16, 24, 32]) test(`Rust ZIP AES-${size * 8} matches Node across transfer and counter boundaries`, () => {
  const key = Uint8Array.from({length: size}, (_, index) => index);
  const input = Uint8Array.from({length: 65573}, (_, index) => index * 197 + 11);
  const original = input.slice();
  const aes = new RustAes(key);
  try {
    for (const position of [0, 15, 65535, 2 ** 40 + 7]) {
      const skip = position % 16;
      const counters = Buffer.alloc(Math.ceil((skip + input.length) / 16) * 16);
      for (let offset = 0; offset < counters.length; offset += 16)
        counters.writeBigUInt64LE(BigInt(Math.floor(position / 16) + offset / 16 + 1), offset);
      const cipher = createCipheriv(`aes-${size * 8}-ecb`, key, null);
      cipher.setAutoPadding(false);
      const stream = Buffer.concat([cipher.update(counters), cipher.final()]);
      const expected = input.map((byte, index) => byte ^ stream[skip + index]!);
      const output = aes.xorZipCtr(input, position);
      assert.deepEqual(output, expected);
      assert.deepEqual(aes.xorZipCtr(output, position), input);
      assert.deepEqual(aes.xorZipCtr(input.subarray(3, 24), position + 3), expected.subarray(3, 24));
      // Hash and cipher handles share an instance but must retain separate state.
      const hash = new RustHash("sha256");
      try { assert.equal(hash.update(output).digest().length, 32); } finally { hash.destroy(); }
    }
    assert.deepEqual(input, original);
    assert.deepEqual(key, Uint8Array.from({length: size}, (_, index) => index));
  } finally { aes.destroy(); }
  aes.destroy();
  assert.throws(() => aes.xorZipCtr(input), /destroyed/);
});

test("Rust AES rejects invalid inputs before crossing the WASM boundary", () => {
  for (const length of [0, 1, 15, 17, 23, 25, 31, 33]) assert.throws(() => new RustAes(new Uint8Array(length)), /key/);
  assert.throws(() => new RustAes([] as unknown as Uint8Array), /Uint8Array/);
  const aes = new RustAes(new Uint8Array(16));
  try {
    for (const position of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER])
      assert.throws(() => aes.xorZipCtr(new Uint8Array(1), position), /position/);
    assert.throws(() => aes.xorZipCtr([] as unknown as Uint8Array), /Uint8Array/);
    assert.deepEqual(aes.xorZipCtr(new Uint8Array()), new Uint8Array());
  } finally { aes.destroy(); }
});
