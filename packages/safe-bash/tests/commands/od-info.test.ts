import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { odCommands } from "../../src/commands/od/index.js";

test("published od handles information options through the shell", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(odCommands());
  try {
    const help = await shell.exec("od --help");
    assert.equal(help.exitCode, 0, help.stderr);
    assert.ok(help.stdout.startsWith("Usage: od [OPTION]... [FILE]...\n"));
    const shorthand = await shell.exec("od -c --help /missing");
    assert.equal(shorthand.exitCode, 0, shorthand.stderr);
    assert.equal(shorthand.stderr, "");
    assert.equal(shorthand.stdout, help.stdout);
    const version = await shell.exec("od --strings --version /missing");
    assert.equal(version.exitCode, 0, version.stderr);
    assert.equal(version.stderr, "");
    assert.equal(version.stdout, "od (safe-bash virtual implementation)\n");
    const invalid = await shell.exec("od -cq --help");
    assert.equal(invalid.exitCode, 2);
    assert.equal(invalid.stdout, "");
    assert.equal(invalid.stderr, "od: invalid option -- 'q'\n");
  } finally { await shell.dispose(); }
});
