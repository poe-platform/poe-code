import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import test from "node:test";
import * as engine from "./index.js";

test("the shared hash factory supports OpenSSL digest callers", () => {
  for (const name of ["md5", "sha1", "sha256", "sha384", "sha512", "sha512/224", "sha512/256", "ripemd160"] as const) {
    const hash = engine.createHasher(name);
    const input = Uint8Array.from({length: 131073}, (_, i) => (i * 197 + 11) & 255);
    const expected = createHash(name.replace("/", "-")).update(input).digest();
    assert.deepEqual(Buffer.from(hash(input)), expected);
    assert.equal(hash.outputLen, expected.length);
    assert.equal(hash.blockLen, name === "sha384" || name.startsWith("sha512") ? 128 : 64);
    const incremental = hash.create().update(input.subarray(0, 65));
    const copy = incremental.clone();
    try {
      assert.deepEqual(Buffer.from(incremental.update(input.subarray(65)).digest()), expected);
      assert.deepEqual(Buffer.from(copy.update(input.subarray(65)).digest()), expected);
    } finally { incremental.destroy(); copy.destroy(); }
  }
});

test("RIPEMD-160 preserves padding boundaries", () => {
  const hash = engine.createHasher("ripemd160");
  for (const length of [0, 1, 55, 56, 63, 64, 65, 127, 128, 129]) {
    const input = Uint8Array.from({length}, (_, i) => (i * 197 + 11) & 255);
    assert.deepEqual(Buffer.from(hash(input)), createHash("ripemd160").update(input).digest(), `length ${length}`);
  }
});

test("SHA-512 variants preserve padding boundaries and distinct initial states", () => {
  for (const name of ["sha512/224", "sha512/256"] as const) {
    const hash = engine.createHasher(name);
    for (const length of [0, 1, 111, 112, 127, 128, 129, 255, 256]) {
      const input = Uint8Array.from({length}, (_, i) => (i * 197 + 11) & 255);
      assert.deepEqual(Buffer.from(hash(input)), createHash(name.replace("/", "-")).update(input).digest(), `${name}: ${length}`);
    }
  }
});
