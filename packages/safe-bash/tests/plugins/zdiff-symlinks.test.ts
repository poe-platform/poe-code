import assert from "node:assert/strict";
import test from "node:test";
import { symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zdiffCommands } from "../../src/commands/zdiff/index.js";

test("bundled zdiff preserves plain symbolic links with --no-dereference", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(zdiffCommands({ maxDecodedBytes: 0 }));
  try {
    await writeFuseFile(fs, "/one", new TextEncoder().encode("same\n"));
    await writeFuseFile(fs, "/two", new TextEncoder().encode("same\n"));
    await symlinkFusePath(fs, "one", "/left");
    await symlinkFusePath(fs, "two", "/right");
    const result = await shell.exec("zdiff --no-dereference left right");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "Symbolic links left and right differ\n", ""]);
  } finally { await shell.dispose(); }
});
