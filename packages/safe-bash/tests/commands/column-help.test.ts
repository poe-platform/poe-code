import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { columnCommands } from "../../src/commands/column/index.js";

test("bundled column help stops final validation while preserving earlier errors", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(columnCommands());
  t.after(() => shell.dispose());
  const help = await shell.exec("column /missing -t -x --help --bad");
  assert.equal(help.exitCode, 0, help.stderr);
  assert.ok(help.stdout.startsWith("Usage: column "));
  assert.equal(help.stderr, "");
  const invalid = await shell.exec("column --bad --help");
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.ok(invalid.stderr.includes("unsupported option: --bad"));
});
