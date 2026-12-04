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
