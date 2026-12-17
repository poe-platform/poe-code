import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zlessCommands } from "../../src/commands/zless/index.js";

test("bundled zless handles wrapper information before pager defaults and input", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(zlessCommands());
  try {
    const help = await shell.exec("zless --help /missing.gz");
    assert.equal(help.exitCode, 0, help.stderr);
    assert.equal(help.stderr, "");
    assert.ok(help.stdout.startsWith("Usage: zless [OPTION]... [FILE]...\n"));
    const version = await shell.exec("LESS=--unknown zless --version /missing.gz");
    assert.equal(version.exitCode, 0, version.stderr);
    assert.equal(version.stderr, "");
    assert.equal(version.stdout, "zless (safe-bash virtual implementation)\n");
  } finally { await shell.dispose(); }
});
