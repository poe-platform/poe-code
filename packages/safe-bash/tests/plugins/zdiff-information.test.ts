import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zdiffCommands } from "../../src/commands/zdiff/index.js";

test("bundled zdiff reports its own information and still diagnoses missing inputs", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), cwd: "/" }).use(zdiffCommands());
  try {
    const help = await shell.exec("zdiff --h missing.gz");
    assert.equal(help.exitCode, 0, help.stderr);
    assert.equal(help.stderr, "");
    assert.ok(help.stdout.startsWith("Usage: zdiff [OPTION]... FILE1 [FILE2]\n"));
    const version = await shell.exec("zdiff --version");
    assert.deepEqual([version.exitCode, version.stdout, version.stderr], [0, "zdiff (safe-bash)\n", ""]);
    const missing = await shell.exec("zdiff missing.gz missing");
    assert.equal(missing.exitCode, 2);
    assert.equal(missing.stdout, "");
    assert.notEqual(missing.stderr, "");
  } finally { await shell.dispose(); }
});
