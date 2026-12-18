import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { awkCommands } from "../../src/commands/awk/index.js";

test("published awk preserves concatenation when replaying a pretty-printed program", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(awkCommands());
  try {
    const printed = await shell.exec(`awk --pretty-print=/program.awk 'BEGIN { concat="X"; print "a" "b" }'`);
    assert.equal(printed.exitCode, 0, printed.stderr);
    assert.equal(printed.stderr, "");
    const replay = await shell.exec("awk -f /program.awk");
    assert.equal(replay.exitCode, 0, replay.stderr);
    assert.equal(replay.stdout, "ab\n");
    assert.equal(replay.stderr, "");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
