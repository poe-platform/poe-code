import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { compilePythonSearch } from "safe-bash-command-csvkit/python-regex";
import { Shell } from "../../src/shell/shell.js";
import { csvgrepCommands, evalSyncCsvgrep } from "../../src/commands/csvgrep/index.js";

test("published csvgrep accepts escaped ranges through shell and sync execution", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  const input = "x\na\nm\nz\nA\n";
  const regex = String.raw`[\x61-\x7a]`;
  const result = await shell.exec(`csvgrep -c1 -r '${regex}'`, { stdin: input });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "x\na\nm\nz\n");
  assert.equal(result.stderr, "");
  assert.equal(evalSyncCsvgrep(new TextEncoder().encode(input), ["-c1", "-r", regex]), result.stdout);
});

test("bundled csvkit retains escaped range compile work limits", () => {
  assert.throws(() => compilePythonSearch(String.raw`[\x61-\x7a]`, () => {}, 5, () => {}), /work budget/);
});

test("published csvgrep ranges filter redirected rows and reject invalid endpoints", async (t) => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvgrepCommands({ replace: true }));
  t.after(() => shell.dispose());
  const input = new TextEncoder().encode("x,y\na,a\na,b\nb,a\n");
  await writeFuseFile(fs, "/input", input);
  const filtered = await shell.exec("csvgrep -c 1- -m a /input > /output");
  assert.equal(filtered.exitCode, 0, filtered.stderr);
  assert.equal(filtered.stdout, "");
  assert.equal(filtered.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "x,y\na,a\n");
  const openRange = await shell.exec("csvgrep -c 1: -m a /input");
  assert.equal(openRange.exitCode, 0, openRange.stderr);
  assert.equal(openRange.stdout, "x,y\na,a\n");
  assert.equal(openRange.stderr, "");
  const invalid = await shell.exec("csvgrep -c 1:3 -m a /input");
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr, "ColumnIdentifierError: Column 3 is invalid. The last column is 'y' at index 2.\n");
  assert.deepEqual(await readFuseFile(fs, "/input"), input);
});
