import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { compilePythonSearch } from "safe-bash-command-csvkit/python-regex";
import { Shell } from "../../src/shell/shell.js";
import { csvgrepCommands, evalSyncCsvgrep } from "../../src/commands/csvgrep/index.js";

test("published csvgrep ignores inline comments through shell and sync execution", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  const input = "x\nab\nac\n";
  const result = await shell.exec("csvgrep -c1 -r 'a(?#hello)b'", { stdin: input });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "x\nab\n");
  assert.equal(result.stderr, "");
  assert.equal(evalSyncCsvgrep(new TextEncoder().encode(input), ["-c1", "-r", "a(?#hello)b"]), result.stdout);
  const invalid = await shell.exec("csvgrep -c1 -r 'a(?#hello'", { stdin: input });
  assert.notEqual(invalid.exitCode, 0);
  assert.equal(invalid.stdout, "");
  assert.notEqual(invalid.stderr, "");
});

test("bundled csvkit charges compilation work for empty inline comments", () => {
  assert.throws(() => compilePythonSearch("(?#)(?#)(?#)", () => {}, 2, () => {}), /work budget/);
});
