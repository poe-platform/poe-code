import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { tsortCommands } from "../../src/commands/tsort/index.js";

test("published tsort preserves Latin-1 diagnostic bytes through the shell", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "fr_FR.ISO-8859-1", LANGUAGE: "fr" } })
    .use(tsortCommands());
  try {
    const result = await shell.exec("tsort f $'caf\\xe9'");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.deepEqual(Buffer.from(result.stderrBytes), Buffer.from(
      "tsort: extra operand 'caf\xe9'\nTry 'tsort --help' for more information.\n", "latin1"));
  } finally { await shell.dispose(); }
});
