import assert from "node:assert/strict";
import test from "node:test";
import { zstdCommands } from "../../src/commands/zstd/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published Zstandard high and fast levels compose with decoding aliases", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(zstdCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("zstd --ultra -22c | zstdcat | zstd --fast=5 -c | unzstd -c", { stdin: "high and fast\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "high and fast\n");
});
