import assert from "node:assert/strict";
import test from "node:test";

test("portable random indices reject biased samples and bind Web Crypto", async context => {
  const { randomInteger } = await import("./random.js");
  const samples = [4294967295, 4294967292, 62, 61];
  const crypto = globalThis.crypto;
  context.mock.method(crypto, "getRandomValues", function(this: unknown, bytes: Uint32Array) {
    assert.equal(this, crypto);
    assert.ok(bytes instanceof Uint32Array);
    assert.equal(bytes.length, 1);
    assert.ok(samples.length > 0);
    bytes[0] = samples.shift()!;
    return bytes;
  });
  assert.equal(randomInteger(62), 0);
  assert.equal(randomInteger(62), 61);
  assert.equal(samples.length, 0);
});

test("portable random validates its range before requesting entropy", async context => {
  const { randomInteger } = await import("./random.js");
  context.mock.method(globalThis.crypto, "getRandomValues", () => assert.fail("unexpected entropy request"));
  for (const maximum of [0, -1, 1.5, NaN, Infinity, 4294967297]) {
    assert.throws(() => randomInteger(maximum), RangeError);
  }
});

test("portable random preserves entropy failures without insecure fallback", async context => {
  const { randomInteger } = await import("./random.js");
  const failure = new Error("entropy unavailable");
  context.mock.method(globalThis.crypto, "getRandomValues", () => { throw failure; });
  context.mock.method(Math, "random", () => assert.fail("insecure entropy fallback"));
  assert.throws(() => randomInteger(62), error => error === failure);
});
