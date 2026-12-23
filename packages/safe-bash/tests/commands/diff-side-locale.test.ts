import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { diffCommands } from "../../src/commands/diff/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled diff uses the shell's character locale for side-by-side padding", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(diffCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/left", new TextEncoder().encode("a界b\n"));
  await writeFuseFile(fs, "/right", new TextEncoder().encode("ac\n"));
  for (const [locale, expected] of [["C", "a界b       | ac\n"], ["C.UTF-8", "a界b     | ac\n"]]) {
    const result = await shell.exec(`LC_ALL=${locale} diff -y -W19 -t /left /right`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, expected, ""]);
  }
});
