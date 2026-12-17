import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { xzCommands } from "../../src/commands/xz/index.js";

test("published xz filter chains compose with xzcat in a shell pipeline", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("hello world"));
  const shell = new Shell({ fs, cwd: "/" }).use(xzCommands());
  try {
    const result = await shell.exec("xz -c --filters1='delta lzma2:dict=1MiB' --filters9='riscv lzma2:dict=1MiB' --block-list=1:4,9:0 /input | xzcat");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "hello world");
  } finally { await shell.dispose(); }
});
