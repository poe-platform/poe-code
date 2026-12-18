import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { diffCommands } from "../../src/commands/diff/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled diff resolves folded directory/file basenames", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(diffCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await mkdirFusePath(fs, "/left");
  for (const path of ["/left/A", "/a"]) await writeFuseFile(fs, path, new TextEncoder().encode("same\n"));
  const result = await shell.exec("diff --ignore-file-name-case -s /left /a");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "Files /left/A and /a are identical\n", ""]);
});
