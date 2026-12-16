import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { odCommands } from "../../src/commands/od/index.js";

test("published od separates integer and floating-point size aliases", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(odCommands());
  try {
    const rejected = await shell.exec("od -An -t xF", { stdin: "abcd" });
    assert.equal(rejected.exitCode, 2);
    assert.equal(rejected.stdout, "");
    assert.equal(rejected.stderr, "od: unsupported type 'xF': use a, c, f4/f8 or d/o/u/x with size 1, 2, 4, or 8\n");
    const accepted = await shell.exec("od -An --endian=little -t xI", { stdin: "abcd" });
    assert.equal(accepted.exitCode, 0, accepted.stderr);
    assert.equal(accepted.stdout, " 64636261\n");
    assert.equal(accepted.stderr, "");
  } finally { await shell.dispose(); }
});
