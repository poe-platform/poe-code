import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { cmpCommands } from "../../src/commands/cmp/index.js";

test("bundled cmp accepts signed-zero counts and preserves input files", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/left", Buffer.from("a"));
  await writeFuseFile(fs, "/right", Buffer.from("b"));
  const shell = new Shell({ fs }).use(cmpCommands());
  t.after(() => shell.dispose());
  for (const [command, exitCode, stdout] of [
    ["cmp -n -0 /left /right", 0, ""],
    ["cmp -b -i -0:-0 /left /right", 1, "/left /right differ: byte 1, line 1 is 141 a 142 b\n"],
  ] as const) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, exitCode, result.stderr);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
  }
  assert.equal(Buffer.from(await readFuseFile(fs, "/left")).toString(), "a");
  assert.equal(Buffer.from(await readFuseFile(fs, "/right")).toString(), "b");
});
