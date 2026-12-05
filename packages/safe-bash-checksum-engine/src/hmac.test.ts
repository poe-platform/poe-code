import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import test from "node:test";
import * as engine from "./index.js";
import {RustHash} from "./hash.js";

test("Rust HMAC matches OpenSSL across key and transfer boundaries without changing callers' bytes", () => {
  for (const name of ["md5", "sha1", "sha256", "sha384", "sha512"] as const) {
    for (const keyLength of [0, 1, 63, 64, 65, 127, 128, 129, 131073]) {
      const storage = Uint8Array.from({length: keyLength + 8}, (_, i) => (i * 17 + 3) & 255);
      const original = storage.slice();
      const key = storage.subarray(3, keyLength + 3);
      for (const length of [0, 55, 56, 64, 111, 112, 128, 131073]) {
        const input = Uint8Array.from({length}, (_, i) => (i * 197 + 11) & 255);
        const before = input.slice();
        const expected = createHmac(name, key).update(input).digest();
        assert.deepEqual(Buffer.from(engine.hmac(name, key, input)), expected, `${name}/${keyLength}/${length}`);
        assert.deepEqual(input, before);
      }
      assert.deepEqual(storage, original);
    }
  }
});

test("Rust HMAC rejects invalid byte inputs and remains usable after failure", () => {
  for (const invalid of ["key", new Uint16Array(2), null, undefined]) {
    assert.throws(() => engine.hmac("sha256", invalid as unknown as Uint8Array, new Uint8Array()), TypeError);
    assert.throws(() => engine.hmac("sha256", new Uint8Array(), invalid as unknown as Uint8Array), TypeError);
  }
  assert.deepEqual(Buffer.from(engine.hmac("sha256", new Uint8Array(), new Uint8Array())),
    createHmac("sha256", new Uint8Array()).digest());
});

test("keyed WASM states preserve clones, interleaving and explicit cleanup", () => {
  const key = new Uint8Array(129).fill(0xab);
  const originalKey = key.slice();
  const input = new Uint8Array(131073).fill(0xcd);
  const hash = new RustHash("sha512", 512, key).update(input.subarray(0, 63));
  key.fill(0);
  const copy = hash.clone();
  const other = new RustHash("sha512", 512, key);
  try {
    const output = new Uint8Array(67).fill(0xff);
    assert.throws(() => hash.digestInto(new Uint8Array(63)), RangeError);
    hash.update(input.subarray(63)).digestInto(output);
    assert.deepEqual(Buffer.from(output.subarray(0, 64)), createHmac("sha512", originalKey).update(input).digest());
    assert.deepEqual(output.subarray(64), new Uint8Array(3).fill(0xff));
    assert.deepEqual(Buffer.from(copy.digest()), createHmac("sha512", originalKey).update(input.subarray(0, 63)).digest());
    assert.deepEqual(Buffer.from(other.digest()), createHmac("sha512", key).digest());
    assert.throws(() => hash.update(input));
    assert.throws(() => hash.digest());
  } finally { hash.destroy(); copy.destroy(); other.destroy(); }
});
