import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { gzipCommands } from "../../src/commands/gzip/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published gzip lists legacy streams through the shell without replacing files", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(gzipCommands());
  t.after(() => shell.dispose());
  const compressed = Buffer.from("1f9d9068cab061f34601", "hex");
  const historical = Buffer.from("1f9e0800000000000003cb48cdc9c9e7020020303a3606000000", "hex");
  await writeFuseFile(fs, "/legacy.Z", compressed);
  await writeFuseFile(fs, "/old.gz", historical);
  const result = await shell.exec("gzip -ql /legacy.Z /old.gz");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout,
    "                 10                   6 -66.7% /legacy\n"
    + "                 26                   6 -33.3% /old\n");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/legacy.Z")), compressed);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/old.gz")), historical);
});
