import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { hostnameCommands } from "../../src/commands/hostname/index.js";

test("published hostname preserves empty operands and files through shell execution", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/empty", new Uint8Array());
  const shell = new Shell({ fs }).use(hostnameCommands({ allowSet: true, hostname: "configured" }));
  try {
    const result = await shell.exec("hostname ''; hostname; hostname restored; hostname; hostname -F /empty; hostname");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "\nrestored\n\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/etc/hostname")), "\n");
  } finally {
    await shell.dispose();
  }
});
