import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { diffCommands } from "../../src/commands/diff/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled side-by-side diff bounds backspaces within each column", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(diffCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/left", new TextEncoder().encode("start\na\b\bb\nend\n"));
  await writeFuseFile(fs, "/right", new TextEncoder().encode("start\n\bac\nend\n"));
  const result = await shell.exec("LC_ALL=C diff -y -W19 -t /left /right");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr],
    [1, "start      start\na\bb        | ac\nend        end\n", ""]);
});
