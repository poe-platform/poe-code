import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zegrepCommands } from "../../src/commands/zegrep/index.js";

test("bundled zegrep forwards device actions and respects POSIX option boundaries", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(zegrepCommands());
  const compressed = gzipSync("hit\nmiss\nHIT\n");
  try {
    await writeFuseFile(fs, "/--help", compressed);
    const match = await shell.exec("POSIXLY_CORRECT= zegrep --devices=skip 'hit|HIT' --help");
    assert.deepEqual([match.exitCode, match.stdout, match.stderr], [0, "hit\nHIT\n", ""]);
    const absent = await shell.exec("POSIXLY_CORRECT=1 zegrep -D read 'absent|missing' --help");
    assert.deepEqual([absent.exitCode, absent.stdout, absent.stderr], [1, "", ""]);
    assert.deepEqual(await readFuseFile(fs, "/--help"), new Uint8Array(compressed));
  } finally { await shell.dispose(); }
});
