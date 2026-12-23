import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { diffCommands } from "../../src/commands/diff/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled diff retains zero-width controls in side-by-side output", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(diffCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/left", new TextEncoder().encode("a\u0007b\na\fb\na\vb\n"));
  await writeFuseFile(fs, "/right", new TextEncoder().encode("ac\nac\nac\n"));
  const result = await shell.exec("diff -y -W19 -t /left /right");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "a\u0007b       | ac\na\fb       | ac\na\vb       | ac\n");
});
