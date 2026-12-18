import assert from "node:assert/strict";
import test from "node:test";
import { bcCommands } from "../../src/commands/bc/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled bc bounds formatting before rejecting oversized numeric output", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() })
    .use(bcCommands({ maxOutputBytes: 1 }));
  t.after(() => shell.dispose());
  const original = BigInt.prototype.toString;
  let largest = 0;
  t.mock.method(BigInt.prototype, "toString", function (this: bigint, radix?: number) {
    const text = original.call(this, radix);
    largest = Math.max(largest, text.length);
    return text;
  });
  const result = await shell.exec("BC_LINE_LENGTH=0 bc", { stdin: "10^1000\n" });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "bc: output exceeds maximum size (1 bytes)\n");
  assert.ok(largest <= 1, `formatted ${largest} digits before rejecting output`);
});
