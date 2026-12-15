import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { colCommands } from "../../src/commands/col/index.js";

test("bundled col resolves Unicode whitespace through shell redirection", async t => {
  const fs = createMemoryFuseFileSystem();
  const input = "a\u2003b\u2003\nc\fd\n";
  await writeFuseFile(fs, "/input", Buffer.from(input));
  const shell = new Shell({ fs }).use(colCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("col -p < /input > /output");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), "a b\ncd\n");
  assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), input);
});
