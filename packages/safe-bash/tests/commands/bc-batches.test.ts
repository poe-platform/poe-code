import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { bcCommands } from "../../src/commands/bc/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled bc reuses a shell across batched file, stdin and expression input", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(bcCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/input", new TextEncoder().encode("a=1;\n".repeat(700) + "a\n"));
  const result = await shell.exec("bc < /input && bc /input");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "1\n1\n");
  assert.equal(result.stderr, "");
  const read = await shell.exec("bc -e '" + "a=1;\n".repeat(700) + "read()*2'", { stdin: "7\n" });
  assert.equal(read.exitCode, 0);
  assert.equal(read.stdout, "14\n");
  assert.equal(read.stderr, "");
});
