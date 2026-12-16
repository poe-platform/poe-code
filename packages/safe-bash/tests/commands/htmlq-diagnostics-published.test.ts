import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { htmlqCommands } from "../../src/commands/htmlq/index.js";

test("published htmlq exposes detailed diagnostics through the shell", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(htmlqCommands());
  t.after(() => shell.dispose());
  const invalid = await shell.exec("htmlq --unknown");
  assert.equal(invalid.exitCode, 2);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr, "htmlq: E_ARGUMENT: Unknown option --unknown\n");
  const valid = await shell.exec("htmlq p -t", { stdin: "<p>Works</p>" });
  assert.equal(valid.exitCode, 0);
  assert.equal(valid.stderr, "");
  assert.equal(valid.stdout, "Works\n");
});
