import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zdiffCommands } from "../../src/commands/zdiff/index.js";

test("bundled zdiff infers a raw counterpart and requires a valid lone archive", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(zdiffCommands());
  try {
    await writeFuseFile(fs, "/a.tgz", gzipSync("old\n"));
    await writeFuseFile(fs, "/a", new TextEncoder().encode("new\n"));
    const difference = await shell.exec("zdiff ./a.tgz");
    assert.deepEqual([difference.exitCode, difference.stdout, difference.stderr], [1, "1c1\n< old\n---\n> new\n", ""]);
    await writeFuseFile(fs, "/bad.gz", new TextEncoder().encode("new\n"));
    await writeFuseFile(fs, "/bad", new TextEncoder().encode("new\n"));
    const invalid = await shell.exec("zdiff bad.gz");
    assert.equal(invalid.exitCode, 2);
    assert.equal(invalid.stdout, "");
    assert.match(invalid.stderr, /not in gzip format/);
    const pair = await shell.exec("zdiff bad.gz bad");
    assert.deepEqual([pair.exitCode, pair.stdout, pair.stderr], [0, "", ""]);
  } finally { await shell.dispose(); }
});
