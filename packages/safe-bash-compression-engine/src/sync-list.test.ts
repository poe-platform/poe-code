import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncCompression } from "./sync.js";

for (const command of ["zstd", "gzip", "xz"]) {
  test(`synchronous ${command} defers listing before reading operands`, () => {
    const plain = new TextEncoder().encode("hello\n");
    const encoded = evalSyncCompression(command, plain, ["-c"]);
    assert.ok(encoded);
    assert.deepEqual(evalSyncCompression(command, encoded, ["-dc"]), plain);
    for (const flag of ["-l", "--list"]) {
      assert.equal(evalSyncCompression(command, encoded, [flag]), undefined);
      let reads = 0;
      assert.equal(evalSyncCompression(command, undefined, [flag, "archive"], () => {
        reads++;
        return encoded;
      }), undefined);
      assert.equal(reads, 0);
    }
  });
}

