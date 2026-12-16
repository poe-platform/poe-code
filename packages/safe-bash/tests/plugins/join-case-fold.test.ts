import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { joinCommands } from "../../src/commands/join/index.js";

test("bundled join folds Latin-1 keys using LC_CTYPE with C collation", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/left", Buffer.from("É L\n", "latin1"));
  await writeFuseFile(fs, "/right", Buffer.from("é R\n", "latin1"));
  const shell = new Shell({ fs, env: { LC_CTYPE: "fr_FR.ISO-8859-1", LC_COLLATE: "C" } }).use(joinCommands());
  try {
    const result = await shell.exec("join --ignore-case --check-order /left /right");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(Buffer.from(result.stdoutBytes), Buffer.from("É L R\n", "latin1"));
  } finally { await shell.dispose(); }
});
