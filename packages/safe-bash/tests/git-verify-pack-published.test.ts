import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell, gitCommands } from "../src/index.js";

test("bundled git rejects a malformed pack index", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(gitCommands());
  try {
    await writeFuseFile(fs, "/bad.idx", new Uint8Array([0x78]));
    const result = await shell.exec("git verify-pack bad.idx");
    assert.notEqual(result.exitCode, 0, JSON.stringify(result));
    assert.ok(result.stderr.includes("bad.idx"));
    assert.ok(!result.stdout.includes(": ok"));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
