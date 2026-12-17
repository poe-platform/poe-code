import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { xxdCommands } from "../../src/commands/xxd/index.js";

test("published xxd supports signed display offsets and rejects oversized dump rows", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("AB"));
  await writeFuseFile(fs, "/output", new TextEncoder().encode("keep"));
  const shell = new Shell({ fs, cwd: "/" }).use(xxdCommands());
  try {
    const shifted = await shell.exec("xxd -c1 -o-1 input");
    assert.equal(shifted.exitCode, 0, shifted.stderr);
    assert.equal(shifted.stdout, "ffffffffffffffff: 41  A\n00000000: 42  B\n");
    assert.equal(shifted.stderr, "");
    const rejected = await shell.exec("xxd -c257 input output");
    assert.equal(rejected.exitCode, 1);
    assert.equal(rejected.stdout, "");
    assert.equal(rejected.stderr, "xxd: invalid number of columns (max. 256).\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "keep");
  } finally {
    await shell.dispose();
  }
});
