import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zdiffCommands } from "../../src/commands/zdiff/index.js";

test("bundled zdiff emits timestamped headers and stable explicit labels", async t => {
  t.mock.method(Date, "now", () => 1_700_000_000_123);
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(zdiffCommands());
  const old = gzipSync("old\n"), next = gzipSync("new\n");
  try {
    await writeFuseFile(fs, "/old.gz", old);
    await writeFuseFile(fs, "/new.gz", next);
    const date = "\t2023-11-14 22:13:20.123000000 +0000";
    const body = "@@ -1 +1 @@\n-old\n+new\n";
    const result = await shell.exec("zdiff -u old.gz new.gz");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, `--- old.gz${date}\n+++ new.gz${date}\n${body}`, ""]);
    const labeled = await shell.exec("zdiff -u --label=before --label=after old.gz new.gz");
    assert.deepEqual([labeled.exitCode, labeled.stdout, labeled.stderr], [1, `--- before\n+++ after\n${body}`, ""]);
    assert.deepEqual(await readFuseFile(fs, "/old.gz"), new Uint8Array(old));
    assert.deepEqual(await readFuseFile(fs, "/new.gz"), new Uint8Array(next));
  } finally { await shell.dispose(); }
});
