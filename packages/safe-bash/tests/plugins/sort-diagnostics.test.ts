import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem, Shell, sortCommands } from "../../src/index.js";

test("public sort preserves check diagnostics and option-shaped output filenames", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/records", Buffer.from("b\na\n"));
  const shell = new Shell({ fs, env: { LC_ALL: "C" } }).use(sortCommands());
  try {
    const checked = await shell.exec("sort -c /records");
    assert.equal(checked.exitCode, 1);
    assert.equal(checked.stdout, "");
    assert.equal(checked.stderr, "sort: /records:2: disorder: a\n");
    const quiet = await shell.exec("sort --chec=quiet /records");
    assert.equal(quiet.exitCode, 1);
    assert.equal(quiet.stdout, "");
    assert.equal(quiet.stderr, "");
    const sorted = await shell.exec("sort -o --check=quiet /records");
    assert.equal(sorted.exitCode, 0, sorted.stderr);
    assert.equal(sorted.stdout, "");
    assert.equal(sorted.stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/--check=quiet")).toString(), "a\nb\n");
    const missing = await shell.exec("sort -c /missing");
    assert.equal(missing.exitCode, 2);
    assert.equal(missing.stdout, "");
    assert.equal(missing.stderr, "sort: open failed: /missing: No such file or directory\n");
  } finally { await shell.dispose(); }
});
