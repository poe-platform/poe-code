import assert from "node:assert/strict";
import test from "node:test";
import { statCommands } from "../../src/commands/stat/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published stat validates cache modes and option prefixes through shell substitutions", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(statCommands());
  try {
    for (const script of [
      "stat --cached default --fo=%F /",
      'value=$(stat --c=d --fo=%F /); stat --p="$value\\n" /',
    ]) {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "directory\n");
      assert.equal(result.stderr, "");
    }
    for (const script of ["stat --cached=never /", "value=$(stat --cached always /)"]) {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /ENOTSUP.*metadata cache/);
    }
  } finally { await shell.dispose(); }
});
