import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createBzip2Commands } from "../../src/commands/bzip2/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled bzcat rejects named-file tests but allows testing redirected stdin", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/plain", new TextEncoder().encode("hello\n"));
  const shell = new Shell({ fs, commands: new CommandRegistry(createBzip2Commands()) });
  try {
    const encoded = await shell.exec("bzip2 -c /plain > /a.bz2");
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    const conflict = await shell.exec("bzcat -t /a.bz2");
    assert.equal(conflict.exitCode, 1);
    assert.equal(conflict.stdout, "");
    assert.equal(conflict.stderr, "bzcat: -c and -t cannot be used together.\n");
    const stdin = await shell.exec("bzcat -t < /a.bz2");
    assert.equal(stdin.exitCode, 0, stdin.stderr);
    assert.equal(stdin.stdout, "");
  } finally {
    await shell.dispose();
  }
});
