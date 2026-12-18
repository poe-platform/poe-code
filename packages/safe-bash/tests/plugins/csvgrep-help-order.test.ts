import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { csvgrepCommands } from "../../src/commands/csvgrep/index.js";

test("bundled csvgrep help overrides deferred argument errors", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("csvgrep --not-real --help --file /missing");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /^usage: csvgrep/);
  assert.equal(result.stderr, "");
  const invalid = await shell.exec("csvgrep --columns --help");
  assert.equal(invalid.exitCode, 2);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr, "error: Expected a value for --columns\n");
});
