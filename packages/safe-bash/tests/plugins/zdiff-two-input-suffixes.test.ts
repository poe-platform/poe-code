import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zdiffCommands } from "../../src/commands/zdiff/index.js";

test("bundled zdiff decodes recognized filenames and compares other files raw", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(zdiffCommands());
  try {
    const compressed = gzipSync("hi\n");
    await writeFuseFile(fs, "/a.bin", compressed);
    await writeFuseFile(fs, "/a.gz", compressed);
    await writeFuseFile(fs, "/b", new TextEncoder().encode("hi\n"));
    const raw = await shell.exec("zdiff a.bin b");
    assert.deepEqual([raw.exitCode, raw.stdout, raw.stderr], [1, "Binary files a.bin and b differ\n", ""]);
    const decoded = await shell.exec("zdiff a.gz b");
    assert.deepEqual([decoded.exitCode, decoded.stdout, decoded.stderr], [0, "", ""]);
    assert.deepEqual(await readFuseFile(fs, "/a.bin"), new Uint8Array(compressed));
    assert.deepEqual(await readFuseFile(fs, "/a.gz"), new Uint8Array(compressed));
  } finally { await shell.dispose(); }
});
