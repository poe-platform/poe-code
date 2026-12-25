import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { prCommands } from "../../src/commands/pr/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled pr excludes form-feed padding from skipped-page numbering", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new TextEncoder().encode("a\n\fb\nc\nd\n"));
  await writeFuseFile(fs, "/b", new TextEncoder().encode("1\n2\n3\n4\n5\n6\n"));
  const shell = new Shell({ fs, cwd: "/" }).use(prCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("pr -t -n.1 -l 2 +2 -m a b");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  // Recorded GNU coreutils output with LC_ALL=C.
  assert.equal(result.stdout, "2.b\t\t\t\t     3\n3.c\t\t\t\t     4\n4.d\t\t\t\t     5\n5.\t\t\t\t     6\n");
});
