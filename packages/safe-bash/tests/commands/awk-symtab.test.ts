import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { awkCommands } from "../../src/commands/awk/index.js";

test("published awk exposes invocation-owned live globals through SYMTAB", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(awkCommands());
  try {
    const result = await shell.exec(`awk 'BEGIN { x=7; print SYMTAB["x"]; x=9; print SYMTAB["x"]; a[1]=x; print isarray(SYMTAB["a"]), SYMTAB["a"][1] }'`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "7\n9\n1 9\n");
    assert.equal(result.stderr, "");
    const next = await shell.exec(`awk 'BEGIN { print ("x" in SYMTAB) }'`);
    assert.equal(next.exitCode, 0, next.stderr);
    assert.equal(next.stdout, "0\n");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
