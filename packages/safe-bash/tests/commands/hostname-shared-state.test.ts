import assert from "node:assert/strict";
import test from "node:test";
import { createReadOnlyFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { hostnameCommands } from "../../src/commands/hostname/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published hostname shares read-only identity across shells", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/etc");
  await writeFuseFile(backing, "/etc/hostname", new TextEncoder().encode("old-file\n"));
  const fs = createReadOnlyFuseFileSystem(backing);
  const setter = new Shell({ fs }).use(hostnameCommands({ allowSet: true }));
  const reader = new Shell({ fs }).use(hostnameCommands());
  try {
    const set = await setter.exec("hostname changed; hostname -y example");
    assert.equal(set.exitCode, 0);
    assert.equal(set.stdout, "");
    assert.equal(set.stderr, "");
    const result = await reader.exec("hostname; hostname -y");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "changed\nexample\n");
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/etc/hostname")), "old-file\n");
  } finally {
    await setter.dispose();
    await reader.dispose();
  }
});
