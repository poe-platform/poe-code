import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { Shell } from "../../src/shell/shell.js";
import { csvgrepCommands, evalSyncCsvgrep } from "../../src/commands/csvgrep/index.js";

test("published csvgrep preserves incomplete repetition braces through shell and sync execution", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  const input = "x\na{1\na\n";
  const result = await shell.exec("csvgrep -cx '-ra{1'", { stdin: input });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "x\na{1\n");
  assert.equal(result.stderr, "");
  assert.equal(evalSyncCsvgrep(new TextEncoder().encode(input), ["-cx", "-ra{1"]), result.stdout);

  const invalid = await shell.exec("csvgrep -cx '-ra{2,1}'", { stdin: input });
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.notEqual(invalid.stderr, "");
});
