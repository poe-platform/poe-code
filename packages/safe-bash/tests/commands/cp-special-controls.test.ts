import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cpCommands } from "../../src/commands/cp/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled cp accepts fallback controls and diagnoses skipped destinations", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Uint8Array.of(1, 0, 2));
  const shell = new Shell({ fs }).use(cpCommands());
  try {
    const copied = await shell.exec("cp --reflink=auto --sparse=never --debug /input /copy");
    assert.equal(copied.exitCode, 0, copied.stderr);
    assert.equal(copied.stderr, "");
    assert.equal(copied.stdout, "'/input' -> '/copy'\ncopy offload: unsupported, reflink: unsupported, sparse detection: unsupported\n");
    const skipped = await shell.exec("cp --update=none-fail /input /copy");
    assert.equal(skipped.exitCode, 1);
    assert.equal(skipped.stdout, "");
    assert.equal(skipped.stderr, "cp: not replacing '/copy'\n");
    assert.deepEqual(await readFuseFile(fs, "/copy"), Uint8Array.of(1, 0, 2));
    const ordinary = await shell.exec("cp /input /ordinary");
    assert.equal(ordinary.exitCode, 0, ordinary.stderr);
    assert.deepEqual(await readFuseFile(fs, "/ordinary"), Uint8Array.of(1, 0, 2));
  } finally { await shell.dispose(); }
});
