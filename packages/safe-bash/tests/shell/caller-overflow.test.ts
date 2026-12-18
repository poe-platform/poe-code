import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("caller preserves the leading-zero overflow diagnostic through nested functions", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  try {
    const result = await shell.exec("f() { caller '09223372036854775808'; }; g() { f; }; g");
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "caller: 09223372036854775808: invalid octal number\ncaller: usage: caller [expr]\n");
  } finally { await shell.dispose(); }
});
