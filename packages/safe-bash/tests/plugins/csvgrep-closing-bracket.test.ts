import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { csvgrepCommands } from "../../src/commands/csvgrep/index.js";

test("published csvgrep treats an unpaired closing bracket as a literal", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  const input = new TextEncoder().encode("x\n]\na\n");
  await writeFuseFile(fs, "/input", input);
  const result = await shell.exec("csvgrep -cx '-r]' /input");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "x\n]\n");
  assert.equal(result.stderr, "");
  const invalid = await shell.exec("csvgrep -cx '-r[' /input");
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr, "error: unterminated character set\n");
  assert.deepEqual(await readFuseFile(fs, "/input"), input);
});
