import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { hostnameCommands } from "../../src/commands/hostname/index.js";

test("published hostname display modes preserve identity through shell execution", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/etc");
  await writeFuseFile(fs, "/etc/hostname", new TextEncoder().encode("original.example\n"));
  await writeFuseFile(fs, "/name", new TextEncoder().encode("changed\n"));
  const shell = new Shell({ fs }).use(hostnameCommands({ allowSet: true }));
  try {
    const result = await shell.exec("hostname -s changed; hostname -f -F /name; hostname");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "original\noriginal.example\noriginal.example\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/etc/hostname")), "original.example\n");
  } finally {
    await shell.dispose();
  }
});
