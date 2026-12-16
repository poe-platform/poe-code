import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { csvgrepCommands } from "../../src/commands/csvgrep/index.js";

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
  const invalid = await shell.exec("csvgrep -c 1:3 -m a /input");
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr, "error: Column 3 does not exist\n");
  assert.deepEqual(await readFuseFile(fs, "/input"), input);
});
