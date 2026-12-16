import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { hostnameCommands } from "../../src/commands/hostname/index.js";

test("published hostname keeps NIS setters separate through shell execution", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/domain", new TextEncoder().encode("other\n"));
  const shell = new Shell({ fs }).use(hostnameCommands({ allowSet: true }));
  try {
    const result = await shell.exec('hostname node.dns.test; hostname -y example; hostname -y; hostname; hostname -y -F /domain; hostname --nis; hostname -d');
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "example\nnode.dns.test\nother\ndns.test\n");
  } finally {
    await shell.dispose();
  }
});
