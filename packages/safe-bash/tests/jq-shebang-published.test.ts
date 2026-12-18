import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { jqCommands } from "../src/commands/jq/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";

test("bundled jq skips a file program's supported shell preamble", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(jqCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/p", new TextEncoder().encode('#!/bin/sh\n# \\\nexec jq -f "$0" "$@"\n1'));
  const result = await shell.exec("jq -nc -f /p");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "1\n");
  assert.equal(result.stderr, "");
});
