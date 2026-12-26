import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zmoreCommands } from "../../src/commands/zmore/index.js";

test("bundled zmore handles wrapper options and preserves literal operands", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(zmoreCommands());
  try {
    const help = await shell.exec("MORE=--unknown zmore --hello /missing.gz");
    assert.equal(help.exitCode, 0, help.stderr);
    assert.equal(help.stderr, "");
    assert.ok(help.stdout.startsWith("Usage: zmore [OPTION]... [FILE]...\n"));
    const version = await shell.exec("zmore --verbose");
    assert.equal(version.exitCode, 0, version.stderr);
    assert.equal(version.stdout, "zmore (safe-bash virtual implementation)\n");
    assert.equal(version.stderr, "");
    const invalid = await shell.exec("zmore -s");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.equal(invalid.stderr, "zmore: -s: unknown option; try 'zmore --help' for help\n");
    await writeFuseFile(fs, "/--version", new TextEncoder().encode("literal\n"));
    const file = await shell.exec("cd /; zmore -- --version");
    assert.equal(file.exitCode, 0, file.stderr);
    assert.equal(file.stdout, "::::::::::::::\n--version\n::::::::::::::\nliteral\n");
    assert.equal(file.stderr, "");
  } finally { await shell.dispose(); }
});
