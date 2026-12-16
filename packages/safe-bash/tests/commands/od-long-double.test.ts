import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { odCommands } from "../../src/commands/od/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published od rejects long double and preserves ordinary double decoding", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 128, 255, 63, 0, 0, 0, 0, 0, 0);
  await writeFuseFile(fs, "/input", input);
  const shell = new Shell({ fs }).use(odCommands());
  try {
    const rejected = await shell.exec("od -An -t fL /input");
    assert.equal(rejected.exitCode, 2);
    assert.equal(rejected.stdout, "");
    assert.equal(rejected.stderr, "od: unsupported type 'fL': use a, c, f4/f8 or d/o/u/x with size 1, 2, 4, or 8\n");
    assert.deepEqual(await readFuseFile(fs, "/input"), input);
    const accepted = await shell.exec("od -An -t fD", { stdin: Uint8Array.of(0, 0, 0, 0, 0, 0, 240, 63) });
    assert.equal(accepted.exitCode, 0, accepted.stderr);
    assert.equal(accepted.stderr, "");
    assert.equal(accepted.stdout, " ".repeat(24) + "1\n");
  } finally {
    await shell.dispose();
  }
});
