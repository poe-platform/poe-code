import assert from "node:assert/strict";
import {pbkdf2Sync} from "node:crypto";
import test, {mock} from "node:test";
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

for (const algorithm of ["md5", "sha1", "sha256", "sha384", "sha512"] as const) {
  test(`cooperative Rust PBKDF2 ${algorithm} matches Node across batch boundaries`, async () => {
    const key = Uint8Array.from({length: 129}, (_, i) => i * 17 + 3);
    const salt = Uint8Array.from({length: 131073}, (_, i) => i * 197 + 11);
    const savedKey = key.slice(), savedSalt = salt.slice();
    const results = await Promise.all([1, 2, 256, 257, 513].map(iterations =>
      RustHash.pbkdf2Async(algorithm, key, salt, iterations, 66, new AbortController().signal)));
    for (const [index, iterations] of [1, 2, 256, 257, 513].entries()) {
      assert.deepEqual(Buffer.from(results[index]!), pbkdf2Sync(key, salt, iterations, 66, algorithm));
    }
    assert.deepEqual(key, savedKey); assert.deepEqual(salt, savedSalt);
  });
}

test("cooperative Rust PBKDF2 cancels large iteration counts and releases keyed state", async () => {
  const controller = new AbortController(), reason = new Error("cancel derivation");
  const key = new Uint8Array(20).fill(7), salt = new Uint8Array(16).fill(11), destroyed: RustHash[] = [];
  const destroy = RustHash.prototype.destroy;
  const cleanup = mock.method(RustHash.prototype, "destroy", function(this: RustHash) { destroyed.push(this); destroy.call(this); });
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await assert.rejects(RustHash.pbkdf2Async("sha1", key, salt, Number.MAX_SAFE_INTEGER, 32, controller.signal), error => error === reason);
    assert.ok(destroyed.length > 0);
    for (const hash of new Set(destroyed)) assert.throws(() => hash.update(new Uint8Array()), /destroyed/);
    assert.deepEqual(key, new Uint8Array(20).fill(7)); assert.deepEqual(salt, new Uint8Array(16).fill(11));
  } finally { clearTimeout(timer); cleanup.mock.restore(); }
});

test("cooperative Rust PBKDF2 owns password and salt state before yielding", async () => {
  const key = new Uint8Array(129).fill(173), salt = new Uint8Array(131073).fill(29);
  const expected = pbkdf2Sync(key, salt, 513, 66, "sha256");
  const pending = RustHash.pbkdf2Async("sha256", key, salt, 513, 66, new AbortController().signal);
  key.fill(0); salt.fill(0);
  assert.deepEqual(Buffer.from(await pending), expected);
});

test("cooperative Rust PBKDF2 erases partial output and rejects already-cancelled work", async () => {
  const controller = new AbortController(), reason = new Error("cancel between blocks"), cleared: Uint8Array[] = [];
  const fill = Uint8Array.prototype.fill;
  const cleanup = mock.method(Uint8Array.prototype, "fill", function(this: Uint8Array, ...args: Parameters<Uint8Array["fill"]>) {
    if (this.length === 41) cleared.push(this);
    return fill.apply(this, args);
  });
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await assert.rejects(RustHash.pbkdf2Async("sha1", new Uint8Array(20), new Uint8Array(16), 1, 41, controller.signal), error => error === reason);
    assert.equal(cleared.length, 1); assert.deepEqual(cleared[0], new Uint8Array(41));
    await assert.rejects(RustHash.pbkdf2Async("sha1", new Uint8Array(), new Uint8Array(), 1, 0, controller.signal), error => error === reason);
  } finally { clearTimeout(timer); cleanup.mock.restore(); }
});

test("cooperative Rust PBKDF2 validates inputs before derivation", async () => {
  const bytes = new Uint8Array(), signal = new AbortController().signal;
  assert.deepEqual(await RustHash.pbkdf2Async("sha256", bytes, bytes, 1, 0, signal), bytes);
  for (const iterations of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])
    await assert.rejects(RustHash.pbkdf2Async("sha256", bytes, bytes, iterations, 32, signal), RangeError);
  for (const length of [-1, 1.5, NaN, Infinity, 2 ** 32])
    await assert.rejects(RustHash.pbkdf2Async("sha256", bytes, bytes, 1, length, signal), RangeError);
  for (const invalid of [undefined, null, [], new Uint16Array(4)]) {
    await assert.rejects(RustHash.pbkdf2Async("sha256", invalid as never, bytes, 1, 32, signal), TypeError);
    await assert.rejects(RustHash.pbkdf2Async("sha256", bytes, invalid as never, 1, 32, signal), TypeError);
  }
});
