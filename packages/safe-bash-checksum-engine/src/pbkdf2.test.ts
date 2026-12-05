import assert from "node:assert/strict";
import {pbkdf2Sync} from "node:crypto";
import test from "node:test";
import {RustHash} from "./hash.js";

const {pbkdf2} = RustHash;

for (const algorithm of ["md5", "sha1", "sha256", "sha384", "sha512"] as const) {
  test(`Rust PBKDF2 ${algorithm} matches Node across input and output boundaries`, () => {
    for (const [keyLength, saltLength, iterations, length] of [
      [0, 0, 1, 1], [65, 63, 2, 66], [129, 65, 17, 129],
      [131073, 131073, 2, 66], [3, 5, 1, 65537],
    ] as const) {
      const key = Uint8Array.from({length: keyLength + 6}, (_, index) => index * 17 + 3).subarray(3, 3 + keyLength);
      const salt = Uint8Array.from({length: saltLength + 6}, (_, index) => index * 197 + 11).subarray(3, 3 + saltLength);
      const savedKey = key.slice(), savedSalt = salt.slice();
      assert.deepEqual(Buffer.from(pbkdf2(algorithm, key, salt, iterations, length)), pbkdf2Sync(key, salt, iterations, length, algorithm));
      assert.deepEqual(key, savedKey);
      assert.deepEqual(salt, savedSalt);
    }
  });
}

test("Rust PBKDF2 rejects values that would truncate at the WASM boundary", () => {
  const bytes = new Uint8Array();
  assert.deepEqual(pbkdf2("sha256", bytes, bytes, 1, 0), bytes);
  for (const iterations of [0, -1, 1.5, NaN, Infinity, 2 ** 32]) {
    assert.throws(() => pbkdf2("sha256", bytes, bytes, iterations, 32), RangeError);
  }
  for (const length of [-1, 1.5, NaN, Infinity, 2 ** 32]) {
    assert.throws(() => pbkdf2("sha256", bytes, bytes, 1, length), RangeError);
  }
  for (const invalid of [undefined, null, [], new Uint16Array(4)]) {
    assert.throws(() => pbkdf2("sha256", invalid as never, bytes, 1, 32), TypeError);
    assert.throws(() => pbkdf2("sha256", bytes, invalid as never, 1, 32), TypeError);
  }
});
