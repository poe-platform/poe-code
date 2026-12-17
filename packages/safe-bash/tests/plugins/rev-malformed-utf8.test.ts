import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { revCommands } from "../../src/commands/rev/index.js";

test("bundled rev stops at malformed UTF-8 while preserving earlier records", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/bad", Uint8Array.from([97, 98, 10, 99, 100, 255, 10]));
  await writeFuseFile(fs, "/later", new TextEncoder().encode("later\n"));
  const shell = new Shell({ fs }).use(revCommands());
  try {
    const result = await shell.exec("rev /bad /later /missing");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "ba\n");
    assert.equal(result.stderr, "rev: fgetwc() failed: Invalid or incomplete multibyte or wide character\n");
    const valid = await shell.exec("rev /later");
    assert.equal(valid.exitCode, 0, valid.stderr);
    assert.equal(valid.stdout, "retal\n");
    assert.equal(valid.stderr, "");
  } finally { await shell.dispose(); }
});
