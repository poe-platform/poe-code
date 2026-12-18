import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncDd } from "../../src/commands/dd/index.js";

test("bundled dd declines unsupported synchronous output operations", () => {
  const input = new TextEncoder().encode("abcd");
  for (const operand of ["seek=2", "conv=fsync", "conv=fdatasync"]) {
    assert.equal(evalSyncDd(input, ["status=none", "bs=1", operand]), undefined);
  }
  assert.equal(evalSyncDd(input, ["status=none", "bs=1", "seek=0"]), "abcd");
});

test("bundled sync dd preserves a leading UTF-8 BOM", () => {
  const input = Uint8Array.of(0xef, 0xbb, 0xbf, 0x41);
  const result = evalSyncDd(input, ["status=none"]);
  assert.equal(result, "\uFEFFA");
  assert.deepEqual(new TextEncoder().encode(result), input);
});
