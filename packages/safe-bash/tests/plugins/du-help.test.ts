import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/shell.js";
import { duCommands } from "../../src/commands/du/index.js";

test("bundled du stops at help while preserving earlier option errors", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(duCommands());
  try {
    const help = await shell.exec("du --help --bad");
    assert.equal(help.exitCode, 0);
    assert.match(help.stdout, /^Usage: du /u);
    assert.equal(help.stderr, "");
    const invalid = await shell.exec("du --bad --help");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.match(invalid.stderr, /unrecognized option/u);
  } finally { await shell.dispose(); }
});
