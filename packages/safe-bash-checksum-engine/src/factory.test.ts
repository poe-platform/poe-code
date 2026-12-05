import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import test from "node:test";
import * as engine from "./index.js";

test("the shared hash factory supports OpenSSL digest callers", () => {
  for (const name of ["md5", "sha1", "sha256", "sha384", "sha512"] as const) {
    const hash = engine.createHasher(name);
    const input = Uint8Array.from({length: 131073}, (_, i) => (i * 197 + 11) & 255);
    const expected = createHash(name).update(input).digest();
    assert.deepEqual(Buffer.from(hash(input)), expected);
    assert.equal(hash.outputLen, expected.length);
    assert.equal(hash.blockLen, name === "sha384" || name === "sha512" ? 128 : 64);
    const incremental = hash.create().update(input.subarray(0, 65));
    const copy = incremental.clone();
    try {
      assert.deepEqual(Buffer.from(incremental.update(input.subarray(65)).digest()), expected);
      assert.deepEqual(Buffer.from(copy.update(input.subarray(65)).digest()), expected);
    } finally { incremental.destroy(); copy.destroy(); }
  }
});
