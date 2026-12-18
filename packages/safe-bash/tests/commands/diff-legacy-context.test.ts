import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { diffCommands } from "../../src/commands/diff/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled diff honors legacy counts when function context selects the format", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(diffCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/left", new TextEncoder().encode("function()\n  before1\n  before2\n  before3\n  old\n  after1\n  after2\n  after3\n"));
  await writeFuseFile(fs, "/right", new TextEncoder().encode("function()\n  before1\n  before2\n  before3\n  new\n  after1\n  after2\n  after3\n"));
  const result = await shell.exec("diff -1 -p -LOLD -LNEW /left /right");
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "*** OLD\n--- NEW\n*************** function()\n*** 4,6 ****\n    before3\n!   old\n    after1\n--- 4,6 ----\n    before3\n!   new\n    after1\n");
});
