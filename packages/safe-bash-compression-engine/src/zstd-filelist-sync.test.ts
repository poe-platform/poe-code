import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncCompression } from "./sync.js";

for (const operands of [[], ["a"]]) {
  test(`synchronous zstd defers file lists with ${operands.length} positional operands`, () => {
    assert.equal(evalSyncCompression("zstd", undefined, ["-c", "--filelist=list", ...operands], () => new TextEncoder().encode("payload")), undefined);
  });
}
