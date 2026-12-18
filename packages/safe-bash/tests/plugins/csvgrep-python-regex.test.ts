import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { Shell } from "../../src/shell/shell.js";
import { csvgrepCommands, evalSyncCsvgrep } from "../../src/commands/csvgrep/index.js";

const regex = "(?x) ^ (?P<word>(?i:é[a-z]+)\\w) - (?P=word) - \\1 $";
const input = new TextEncoder().encode("value\nÉAbé-ÉAbé-ÉAbé\nÉAbé-ÉAbé-ÉAbx\n");
const output = "value\nÉAbé-ÉAbé-ÉAbé\n";

test("published csvgrep filters Python Unicode captures through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/input", input);
  const result = await shell.exec(`csvgrep -c value -r '${regex}' /input`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, output);
  assert.equal(result.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/input"), input);
});

test("sync csvgrep uses the same published Python matcher", () => {
  assert.equal(evalSyncCsvgrep(input, ["-c", "value", "-r", regex]), output);
});
