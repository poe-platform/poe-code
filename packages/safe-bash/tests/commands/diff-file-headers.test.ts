import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { setattrFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { diffCommands } from "../../src/commands/diff/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled diff emits patch metadata and honors explicit labels", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(diffCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/new", new TextEncoder().encode("new\n"));
  await setattrFusePath(fs, "/new", { mtimeNs: 1_700_000_000_123_456_789n });
  const result = await shell.exec("diff -Nu /missing /new");
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "--- /missing\t1970-01-01 00:00:00.000000000 +0000\n+++ /new\t2023-11-14 22:13:20.123456789 +0000\n@@ -0,0 +1 @@\n+new\n");
  const labeled = await shell.exec("diff -Nc --label=BEFORE --label=AFTER /missing /new");
  assert.equal(labeled.exitCode, 1, labeled.stderr);
  assert.equal(labeled.stderr, "");
  assert.equal(labeled.stdout, "*** BEFORE\n--- AFTER\n***************\n*** 0 ****\n--- 1 ----\n+ new\n");
});
