import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "safe-bash-contracts/filesystem";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { grepCommands } from "../../src/commands/grep/index.js";

test("bundled grep excludes explicit path suffixes and keeps recursive basename matching", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(grepCommands());
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/dir/nested", { recursive: true });
  await writeFuseFile(fs, "/dir/a.txt", new TextEncoder().encode("alpha\n"));
  await writeFuseFile(fs, "/dir/nested/d.txt", new TextEncoder().encode("beta\n"));
  for (const command of [
    "grep --exclude=dir/a.txt alpha /dir/a.txt",
    "grep -r --exclude-dir=dir/nested beta /dir/nested",
  ]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 1, command);
    assert.equal(result.stdout, "", command);
    assert.equal(result.stderr, "", command);
  }
  const recursive = await shell.exec("grep -r --exclude=dir/a.txt alpha /dir");
  assert.equal(recursive.exitCode, 0, recursive.stderr);
  assert.equal(recursive.stdout, "/dir/a.txt:alpha\n");
  assert.equal(recursive.stderr, "");
});
