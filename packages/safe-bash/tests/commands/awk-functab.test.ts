import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { awkCommands } from "../../src/commands/awk/index.js";

test("published awk exposes a read-only function table through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(awkCommands());
  try {
    const result = await shell.exec(`awk 'function f() { return 1 } BEGIN {
      print ("length" in FUNCTAB), ("f" in FUNCTAB), ("absent" in FUNCTAB)
      print FUNCTAB["length"], FUNCTAB["f"]
    }'`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "1 1 0\nlength f\n");
    assert.equal(result.stderr, "");
    const mutation = await shell.exec(`awk 'BEGIN { delete FUNCTAB["length"] }'`);
    assert.equal(mutation.exitCode, 2);
    assert.match(mutation.stderr, /FUNCTAB/);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
