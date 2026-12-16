import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { odCommands } from "../../src/commands/od/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("od accepts GNU byte counts through the shell without changing input", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode("abc");
  await writeFuseFile(fs, "/input", input);
  const shell = new Shell({ fs }).use(odCommands());
  try {
    for (const count of ["1G", "1T", "1EiB", "18446744073709551615"]) {
      const result = await shell.exec(`od -An -tx1 -N${count} /input`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, " 61 62 63\n");
    }
    const strings = await shell.exec("od -An -S1K", { stdin: "a".repeat(1024) + "\0" });
    assert.equal(strings.exitCode, 0, strings.stderr);
    assert.equal(strings.stderr, "");
    assert.equal(strings.stdout, "a".repeat(1024) + "\n");
    const skipped = await shell.exec("od -j1T /input");
    assert.equal(skipped.exitCode, 1);
    assert.equal(skipped.stdout, "");
    assert.equal(skipped.stderr, "od: cannot skip past end of input\n");
    assert.deepEqual(await readFuseFile(fs, "/input"), input);
  } finally {
    await shell.dispose();
  }
});
