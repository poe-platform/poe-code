import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { rgCommands } from "../../src/commands/rg/index.js";

test("published rg preserves Unicode classes and Rust set syntax through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode("١٢\na\u2003b\nabc\n");
  await writeFuseFile(fs, "/input", input);
  const shell = new Shell({ fs }).use(rgCommands());
  try {
    for (const [script, stdout, exitCode] of [
      ["rg -no '\\d+' input", "1:١٢\n", 0],
      ["rg -no '\\s' input", "2:\u2003\n", 0],
      ["rg -o '(?-u:\\d+)' input", "", 1],
      ["rg -o '[a-z--aeiou]+' input", "b\nbc\n", 0],
      ["rg -o '[a[b]]+' input", "a\nb\nab\n", 0],
    ] as const) {
      const result = await shell.exec(script);
      assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode }, { stdout, stderr: "", exitCode });
    }
    assert.deepEqual(await readFuseFile(fs, "/input"), input);
  } finally { await shell.dispose(); }
});
