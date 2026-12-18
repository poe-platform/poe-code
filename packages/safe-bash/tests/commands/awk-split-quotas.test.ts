import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { awkCommands } from "../../src/commands/awk/index.js";

test("published awk reclaims split separators before admitting replacement fields", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(awkCommands({ maxArrayEntries: 32 }));
  try {
    const result = await shell.exec(`awk 'BEGIN {
      delete ENVIRON
      for (i=1; i<32; i++) s[i]="old"
      print split("x,y", a, ",", s), a[1], a[2], s[1], length(s)
    }'`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "2 x y , 1\n");
    assert.equal(result.stderr, "");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
