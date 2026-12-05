import assert from "node:assert/strict";
import {createHash as nativeHash} from "node:crypto";
import test from "node:test";
import {createHash} from "./index.js";
import {md5} from "./md5.js";
import {sha256} from "./sha256.js";

test("incremental digests match native hashes across padding and input chunk boundaries", () => {
  for (const algorithm of ["md5", "sha1", "sha224", "sha256", "sha384", "sha512", "sm3", "blake2b", "sha3"] as const) {
    for (const bits of algorithm === "sha3" ? [224, 256, 384, 512] : [512]) {
      const nativeName = algorithm === "sha3" ? `sha3-${bits}` : algorithm === "blake2b" ? "blake2b512" : algorithm;
      for (const length of [0, 1, 55, 56, 63, 64, 65, 111, 112, 127, 128, 129, 143, 144, 145, 257, 4096]) {
        const input = Uint8Array.from({length}, (_, i) => (i * 197 + 11) & 255);
        const expected = nativeHash(nativeName).update(input).digest();
        for (const size of [1, 7, 64, 113, 997]) {
          const hash = createHash(algorithm, bits);
          try {
            hash.update(new Uint8Array());
            for (let i = 0; i < input.length; i += size) hash.update(input.subarray(i, i + size));
            hash.update(new Uint8Array());
            assert.deepEqual(Buffer.from(hash.digest()), expected, `${algorithm}/${bits}, input ${length}, chunks ${size}`);
          } finally { hash.destroy(); }
        }
      }
    }
  }
});

test("standalone content hashes retain callable and incremental APIs", () => {
  const a = new TextEncoder().encode("café ");
  const b = new TextEncoder().encode("😀");
  for (const [name, algorithm] of [["md5", md5], ["sha256", sha256]] as const) {
    const expected = nativeHash(name).update(a).update(b).digest();
    assert.deepEqual(Buffer.from(algorithm(Uint8Array.from([...a, ...b]))), expected);
    const left = algorithm.create();
    const right = algorithm.create();
    try {
      assert.equal(left.update(a), left);
      right.update(b);
      assert.deepEqual(Buffer.from(left.update(b).digest()), expected);
      assert.deepEqual(Buffer.from(right.digest()), nativeHash(name).update(b).digest());
    } finally { left.destroy(); right.destroy(); }
  }
});

test("standalone hashes preserve cloning, metadata and digestInto", () => {
  assert.deepEqual(sha256.oid, Uint8Array.of(6, 9, 96, 134, 72, 1, 101, 3, 4, 2, 1));
  const prefix = new Uint8Array(131073).fill(0xa7);
  for (const [name, algorithm] of [["md5", md5], ["sha256", sha256]] as const) {
    const hash = algorithm.create().update(prefix);
    const copy = hash.clone();
    const reused = hash._cloneInto(algorithm.create().update(new Uint8Array([9])));
    assert.equal(algorithm.outputLen, name === "md5" ? 16 : 32);
    assert.equal(algorithm.blockLen, 64);
    assert.equal(algorithm.canXOF, false);
    assert.equal(hash.outputLen, algorithm.outputLen);
    assert.equal(hash.blockLen, algorithm.blockLen);
    assert.equal(hash.canXOF, false);
    const extra = new Uint8Array([1, 2, 3]);
    const out = new Uint8Array(hash.outputLen + 4).fill(0xa5);
    assert.throws(() => hash.digestInto(new Uint8Array(hash.outputLen - 1)));
    hash.update(extra).digestInto(out);
    assert.deepEqual(Buffer.from(out.subarray(0, hash.outputLen)), nativeHash(name).update(prefix).update(extra).digest());
    assert.deepEqual(out.subarray(hash.outputLen), new Uint8Array(4).fill(0xa5));
    assert.deepEqual(Buffer.from(copy.digest()), nativeHash(name).update(prefix).digest());
    assert.deepEqual(Buffer.from(reused.update(extra).digest()), nativeHash(name).update(prefix).update(extra).digest());
    assert.throws(() => hash.update(extra));
    assert.throws(() => hash.digest());
    hash.destroy(); hash.destroy(); copy.destroy(); reused.destroy();
    const destroyed = algorithm.create();
    destroyed.destroy();
    assert.throws(() => destroyed.update(extra));
    assert.throws(() => destroyed.digest());
  }
});

test("variable hash lengths reject fractional and wrapping WASM arguments", () => {
  for (const bits of [-1, 0, 7, 9, 127.5, 513, 2 ** 32 + 256, NaN, Infinity]) {
    assert.throws(() => createHash("blake2b", bits));
    assert.throws(() => createHash("sha3", bits));
  }
});

test("large byte views and interleaved digests preserve input ownership", () => {
  const storage = Uint8Array.from({length: 200003}, (_, i) => (i * 13 + 7) & 255);
  const input = storage.subarray(17, -9);
  for (const algorithm of ["md5", "sha1", "sha224", "sha256", "sha384", "sha512", "sm3", "blake2b", "sha3"] as const) {
    const name = algorithm === "sha3" ? "sha3-512" : algorithm === "blake2b" ? "blake2b512" : algorithm;
    const expected = nativeHash(name).update(input).digest();
    const a = createHash(algorithm), b = createHash(algorithm);
    a.update(input);
    b.update(input.subarray(0, 1));
    b.update(input.subarray(1));
    assert.deepEqual(Buffer.from(a.digest()), expected);
    assert.deepEqual(Buffer.from(b.digest()), expected);
    a.destroy(); b.destroy();
  }
  const copied = new Uint8Array([1, 2, 3]);
  const hash = sha256.create().update(copied);
  copied.fill(0);
  assert.deepEqual(Buffer.from(hash.digest()), nativeHash("sha256").update(new Uint8Array([1, 2, 3])).digest());
});
