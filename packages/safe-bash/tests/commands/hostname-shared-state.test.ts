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

test("published hostname reads session identity before an oversized stale file", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/etc");
  await writeFuseFile(backing, "/etc/hostname", new TextEncoder().encode("stale-too-long\n"));
  const shell = new Shell({ fs: createReadOnlyFuseFileSystem(backing) })
    .use(hostnameCommands({ allowSet: true, limits: { maxFileBytes: 4 } }));
  try {
    const result = await shell.exec("hostname new && hostname");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "new\n");
    assert.equal(result.stderr, "");
    const substitution = await shell.exec('name=$(hostname)', { onState() {} });
    assert.equal(substitution.exitCode, 0);
    assert.equal(substitution.stderr, "");
    assert.ok(substitution?.state?.variables);
    assert.equal(substitution.state?.variables.name, "new");
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/etc/hostname")), "stale-too-long\n");
  } finally {
    await shell.dispose();
  }
});
