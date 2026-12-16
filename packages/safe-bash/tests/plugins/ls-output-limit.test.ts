import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { lsCommands } from "../../src/commands/ls/index.js";

test("published ls plugin enforces and resets its output budget through Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new Uint8Array());
  await writeFuseFile(fs, "/b", new Uint8Array());
  const shell = new Shell({ fs, cwd: "/" }).use(lsCommands({ limits: { maxOutputBytes: 2 } }));
  try {
    const limited = await shell.exec("ls a b");
    assert.equal(limited.exitCode, 1);
    assert.equal(limited.stdout, "a\n");
    assert.ok(limited.stderr.includes("ls output limit exceeded (2)"), limited.stderr);
    const next = await shell.exec("ls a");
    assert.equal(next.exitCode, 0);
    assert.equal(next.stdout, "a\n");
    assert.equal(next.stderr, "");
  } finally { await shell.dispose(); }
});
