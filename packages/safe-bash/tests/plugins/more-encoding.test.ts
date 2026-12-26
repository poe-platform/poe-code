import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { moreCommands } from "../../src/commands/more/index.js";

test("bundled more searches using locale and preserves selected bytes", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(moreCommands());
  t.after(() => shell.dispose());
  const input = Buffer.from("skip\nCafé\n\n\nÿ\0", "latin1");
  await writeFuseFile(fs, "/input", input);
  const result = await shell.exec("LC_ALL=fr_FR.ISO-8859-1 LESSCHARSET=utf-8 more -s +/Café /input");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(Buffer.from(result.stdoutBytes), Buffer.from("::::::::::::::\n/input\n::::::::::::::\nCafé\n\nÿ\0", "latin1"));
  const selected = await shell.exec("more +2 /input");
  assert.equal(selected.exitCode, 0, selected.stderr);
  assert.equal(selected.stderr, "");
  assert.deepEqual(Buffer.from(selected.stdoutBytes), Buffer.concat([Buffer.from("::::::::::::::\n/input\n::::::::::::::\n"), input.subarray(5)]));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);
});
