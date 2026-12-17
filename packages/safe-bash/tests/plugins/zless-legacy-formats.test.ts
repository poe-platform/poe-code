import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zlessCommands } from "../../src/commands/zless/index.js";

test("bundled zless decodes pack and SCO LZH before a plain operand", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/pack.z", Buffer.from("1f1e00000004020100414285", "hex"));
  await writeFuseFile(fs, "/lzh.z", Buffer.from("1fa0000420042430b700600000", "hex"));
  await writeFuseFile(fs, "/plain", new TextEncoder().encode("plain\n"));
  const shell = new Shell({ fs }).use(zlessCommands());
  try {
    const result = await shell.exec("zless /pack.z /lzh.z /plain");
    assert.equal(result.stdout, "ABBAABBAplain\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  } finally { await shell.dispose(); }
});
