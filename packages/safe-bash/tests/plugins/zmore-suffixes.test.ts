import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zmoreCommands } from "../../src/commands/zmore/index.js";

test("bundled zmore resolves a missing name to compressed input without changing it", async () => {
  const fs = createMemoryFuseFileSystem();
  const compressed = gzipSync("archived log\n");
  await writeFuseFile(fs, "/log.gz", compressed);
  const shell = new Shell({ fs }).use(zmoreCommands());
  try {
    const result = await shell.exec("zmore log");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "::::::::::::::\nlog\n::::::::::::::\narchived log\n");
    assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/log.gz"), new Uint8Array(compressed));
  } finally { await shell.dispose(); }
});
