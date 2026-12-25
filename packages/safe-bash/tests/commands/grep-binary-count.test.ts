import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "safe-bash-contracts/filesystem";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { grepCommands } from "../../src/commands/grep/index.js";

test("bundled grep counts binary segments and retains text line counts", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(grepCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/a", new TextEncoder().encode("hit\0hit\n"));
  for (const [flags, stdout] of [["-Fc", "2\n"], ["-ac", "1\n"]]) {
    const result = await shell.exec(`grep ${flags} hit /a`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
  }
});
