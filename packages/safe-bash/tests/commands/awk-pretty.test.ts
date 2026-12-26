import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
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

test("published awk pretty-prints implicit actions for Shell replay", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(awkCommands());
  try {
    await writeFuseFile(fs, "/input", new TextEncoder().encode("alpha\nbeta two\nz\n"));
    const source = 'BEGIN { print "start" }\n/a/\nNF > 1\nNR == 1, NR == 2\nEND { print "end" }';
    const generated = await shell.exec(`awk --pretty-print=/program.awk '${source}' /input`);
    assert.equal(generated.exitCode, 0, generated.stderr);
    assert.equal(generated.stdout, "");
    assert.equal(generated.stderr, "");
    const replay = await shell.exec("awk -f /program.awk /input");
    assert.equal(replay.exitCode, 0, replay.stderr);
    assert.equal(replay.stdout, "start\nalpha\nalpha\nbeta two\nbeta two\nbeta two\nend\n");
    assert.equal(replay.stderr, "");
  } finally { await shell.dispose(); await fs.destroy(); }
});
