import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncCompression } from "./sync.js";

for (const command of ["xz", "zstd", "bzip2", "lzma", "gzip"]) {
  test(`synchronous ${command} results remain independent across invocations`, () => {
    const plain = new TextEncoder().encode("caller-owned compression output\n");
    const compressed = evalSyncCompression(command, plain, ["-c"]);
    assert.ok(compressed);
    const expectedCompressed = compressed.slice();
    for (const [input, args, expected] of [
      [plain, ["-c"], expectedCompressed],
      [expectedCompressed, ["-dc"], plain],
    ] as const) {
      const first: Uint8Array | undefined = args[0] === "-c" ? compressed : evalSyncCompression(command, input, args);
      assert.deepEqual(first, expected);
      assert.ok(first);
      first.fill(0);
      const second = evalSyncCompression(command, input, args);
      assert.deepEqual(second, expected);
      assert.ok(second);
      second.fill(255);
      assert.deepEqual(evalSyncCompression(command, input, args), expected);
    }
  });
}
