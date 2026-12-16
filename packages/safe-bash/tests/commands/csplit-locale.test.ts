import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { csplitCommands } from "../../src/commands/csplit/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled csplit honors language collation and a per-command C override", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("1\né\nz\n"));
  const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: "en_US.UTF-8" } }).use(csplitCommands());
  try {
    const language = await shell.exec("csplit -f /language /input '/^[a-z]$/'");
    assert.equal(language.exitCode, 0, language.stderr);
    assert.equal(language.stdout, "2\n5\n");
    assert.equal(language.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/language00")), "1\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/language01")), "é\nz\n");
    const c = await shell.exec("LC_ALL=C csplit -f /byte /input '/^[a-z]$/'");
    assert.equal(c.exitCode, 0, c.stderr);
    assert.equal(c.stdout, "5\n2\n");
    assert.equal(c.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/byte00")), "1\né\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/byte01")), "z\n");
  } finally {
    await shell.dispose();
  }
});
