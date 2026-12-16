import assert from "node:assert/strict";
import test from "node:test";
import { replaceArgument } from "./internal.js";

test("argument replacement preserves native path bytes and neighboring literals", () => {
  assert.deepEqual(replaceArgument("x{}y{}", "{}", Uint8Array.of(255)), Uint8Array.of(120, 255, 121, 255));
  assert.deepEqual(replaceArgument(Uint8Array.of(254, 123, 125), "{}", Uint8Array.of(255)), Uint8Array.of(254, 255));
  assert.equal(replaceArgument("x{}", "{}", "é"), "xé");
});
