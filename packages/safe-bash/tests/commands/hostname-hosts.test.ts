import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { hostnameCommands } from "../../src/commands/hostname/index.js";

test("hostname resolves virtual hosts through shell execution", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/etc");
  await writeFuseFile(fs, "/etc/hostname", new TextEncoder().encode("node\n"));
  await writeFuseFile(fs, "/etc/hosts", new TextEncoder().encode("192.0.2.10 canonical.example.test node alias\n"));
  const shell = new Shell({ fs }).use(hostnameCommands({ ipAddress: "192.0.2.10" }));
  try {
    const result = await shell.exec("hostname -f; hostname -d; hostname -a; hostname -A; hostname");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "canonical.example.test\nexample.test\nnode alias \ncanonical.example.test \nnode\n");
  } finally {
    await shell.dispose();
  }
});
