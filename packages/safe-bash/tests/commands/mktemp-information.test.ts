import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { createMktempCommands } from "../../src/commands/mktemp/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled mktemp handles information after -t without creating files", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, commands: new CommandRegistry(createMktempCommands()) });
  try {
    for (const option of ["--help", "--version"]) {
      const plain = await shell.exec(`mktemp ${option}`);
      assert.equal(plain.exitCode, 0);
      assert.equal(plain.stderr, "");
      assert.ok(plain.stdout.startsWith(option === "--help" ? "Usage: mktemp " : "mktemp (safe-bash"));
      for (const flags of ["-t", "-dt", "-d"]) {
        const result = await shell.exec(`mktemp ${flags} ${option}`);
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, plain.stdout);
      }
    }
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  } finally {
    await shell.dispose();
  }
});
