import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { hostnameCommands } from "../../src/commands/hostname/index.js";

test("published hostname sets the first file token through shell execution", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/name", new TextEncoder().encode("\n# hostname\n  one\ttwo\n"));
  const shell = new Shell({ fs }).use(hostnameCommands({ allowSet: true }));
  try {
    const result = await shell.exec("hostname -F /name && hostname");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "one\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/etc/hostname")), "one\n");
  } finally {
    await shell.dispose();
  }
});
