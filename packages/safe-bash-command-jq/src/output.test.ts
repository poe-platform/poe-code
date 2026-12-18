import assert from "node:assert/strict";
import test from "node:test";
import { JqLimitError } from "safe-bash-query-engine/limits";
import { encodeOutput } from "./output.js";

test("general output encoding admits ASCII at a small byte boundary", t => {
  // Exercise the encoder used when the staging slab cannot fit the result,
  // without constructing a slab-sized payload.
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  assert.throws(() => encodeOutput("abcd", "", "\n", 4), JqLimitError);
  assert.equal(encode.mock.callCount(), 0);
  assert.deepEqual(encodeOutput("abcd", "", "\n", 5), Uint8Array.of(97, 98, 99, 100, 10));
  assert.equal(encode.mock.callCount(), 1);
});

test("output framing counts both the sequence prefix and suffix", t => {
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  assert.throws(() => encodeOutput("", "\x1e", "\n", 1), JqLimitError);
  assert.equal(encode.mock.callCount(), 0);
  assert.deepEqual(encodeOutput("", "\x1e", "\n", 2), Uint8Array.of(30, 10));
});
