import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zcmpCommands } from "../../src/commands/zcmp/index.js";

test("bundled zcmp derives a counterpart and rejects a lone plain filename", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(zcmpCommands());
  try {
    await writeFuseFile(fs, "/a.Z", gzipSync("hi\n"));
    await writeFuseFile(fs, "/a", new TextEncoder().encode("hi\n"));
    const compared = await shell.exec("zcmp a.Z");
    assert.deepEqual([compared.exitCode, compared.stdout, compared.stderr], [0, "", ""]);
    const rejected = await shell.exec("zcmp a", { stdin: "hi\n" });
    assert.deepEqual([rejected.exitCode, rejected.stdout, rejected.stderr], [2, "", "zcmp: a: unknown compressed file extension\n"]);
  } finally { await shell.dispose(); }
});

test("bundled zcmp reports decoded input labels and its own help", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(zcmpCommands());
  try {
    await writeFuseFile(fs, "/a.gz", gzipSync("x"));
    await writeFuseFile(fs, "/b.gz", gzipSync("y"));
    const compared = await shell.exec("zcmp a.gz b.gz");
    assert.deepEqual([compared.exitCode, compared.stdout, compared.stderr], [1, "/dev/fd/5 - differ: char 1, line 1\n", ""]);
    const help = await shell.exec("zcmp --help");
    assert.equal(help.exitCode, 0);
    assert.ok(help.stdout.startsWith("Usage: zcmp "));
    assert.ok(help.stdout.includes("If FILE2 is omitted"));
    assert.equal(help.stderr, "");
  } finally { await shell.dispose(); }
});
