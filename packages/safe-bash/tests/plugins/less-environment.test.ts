import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { lessCommands } from "../../src/commands/less/index.js";

test("bundled less receives exported defaults and preserves Latin-1 search output", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(lessCommands());
  t.after(() => shell.dispose());
  const input = Buffer.from("skip\nCafé noir\ntail\n", "latin1");
  await writeFuseFile(fs, "/input", input);
  const result = await shell.exec("export LESS='-NpCafé noir' LESSCHARSET=latin1; less /input");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(Buffer.from(result.stdoutBytes), Buffer.from("     2  Café noir\n     3  tail\n", "latin1"));
  const override = await shell.exec("LESS='-NpCafé noir' LESSCHARSET=latin1 less -n /input");
  assert.equal(override.exitCode, 0, override.stderr);
  assert.deepEqual(Buffer.from(override.stdoutBytes), input.subarray(5));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), input);
});
