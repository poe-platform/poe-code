import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { joinCommands } from "../../src/commands/join/index.js";

test("bundled join collates Latin-1 keys without changing output bytes", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/left", Buffer.from("é L1\nz L2\n", "latin1"));
  await writeFuseFile(fs, "/right", Buffer.from("é R1\nz R2\n", "latin1"));
  const shell = new Shell({ fs, env: { LC_ALL: "de_DE.ISO-8859-15@euro" } }).use(joinCommands());
  try {
    const result = await shell.exec("join --check-order /left /right");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(Buffer.from(result.stdoutBytes), Buffer.from("é L1 R1\nz L2 R2\n", "latin1"));
  } finally { await shell.dispose(); }
});
