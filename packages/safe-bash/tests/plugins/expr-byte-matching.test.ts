import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exprCommands } from "../../src/commands/expr/index.js";

test("bundled expr preserves byte captures through POSIX shell redirection", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exprCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("LC_ALL=POSIX expr é : '\\(.\\)' > /capture");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/capture"), Uint8Array.of(195, 10));
});
