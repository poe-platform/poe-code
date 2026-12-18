import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { portableSearchCommands } from "../../src/commands/search/portable.js";

test("published search engine supports wider profiles through grep and rg", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode("ab aab cb\n");
  await writeFuseFile(fs, "/input", input);
  const shell = new Shell({ fs }).use(portableSearchCommands());
  try {
    for (const [script, stdout, exitCode] of [
      ["grep -oP '(?x)(?<=a{1,2}) b' /input", "b\nb\n", 0],
      ["grep -oP '(?x)(?<=z{1,2}) b' /input", "", 1],
      ["rg -oP '(?U)a+' /input", "a\na\na\n", 0],
    ] as const) {
      const result = await shell.exec(script);
      assert.equal(result.stdout, stdout);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, exitCode);
    }
    assert.deepEqual(await readFuseFile(fs, "/input"), input);
  } finally {
    await shell.dispose();
  }
});
