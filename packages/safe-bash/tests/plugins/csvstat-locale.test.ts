import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";
import { csvkitCommands } from "../../src/commands/csvkit/index.js";

test("bundled csvstat uses C-locale numbers by default", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvkitCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/numbers.csv", new TextEncoder().encode("x\n1e27\n0.123\n"));
  const result = await shell.exec("csvstat -y0 --max /numbers.csv");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "1000000000000000013287555072\n");
});

test("bundled csvstat returns None for a comma-prefixed decimal format", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvkitCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("csvstat -y0 --min --decimal-format %,.3f", { stdin: "score\n1234.5\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "None\n");
  assert.equal(result.stderr, "");
});
