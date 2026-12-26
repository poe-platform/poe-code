import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("caller builtin preserves numeric operand whitespace rules through nested functions", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  try {
    for (const operand of ["\u00a00"]) {
      const result = await shell.exec(`f() { caller "$1"; }; g() { f "$1"; }; g '${operand}'`);
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, `caller: ${operand}: invalid number\ncaller: usage: caller [expr]\n`);
    }
    for (const operand of ["0\n", " \t0\t"]) {
      const result = await shell.exec(`f() { caller "$1"; }; g() { f "$1"; }; g '${operand}'`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, "1 g shell\n");
      assert.equal(result.stderr, "");
    }
  } finally { await shell.dispose(); }
});
