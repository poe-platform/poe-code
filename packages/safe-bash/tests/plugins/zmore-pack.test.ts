import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zmoreCommands } from "../../src/commands/zmore/index.js";

// Recorded GNU gzip -dc output: ABBA, exit 0, empty stderr.
const packed = Buffer.from("1f1e00000004020100414285", "hex");

test("bundled zmore decodes pack and gzip without changing either source", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(zmoreCommands());
  try {
    for (const [name, bytes] of [["pack.z", packed], ["gzip.gz", gzipSync("ABBA")]] as const) {
      await writeFuseFile(fs, "/" + name, bytes);
      const result = await shell.exec("zmore /" + name);
      assert.equal(result.stdout, `::::::::::::::\n/${name}\n::::::::::::::\nABBA`);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/" + name), new Uint8Array(bytes));
    }
  } finally { await shell.dispose(); }
});

test("bundled zmore enforces the decoded byte budget for pack input", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(zmoreCommands({ maxDecodedBytes: 3 }));
  try {
    await writeFuseFile(fs, "/pack.z", packed);
    const result = await shell.exec("zmore /pack.z");
    assert.equal(result.stdout, "");
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /decompression decoded byte limit exceeded/u);
    assert.deepEqual(await readFuseFile(fs, "/pack.z"), new Uint8Array(packed));
  } finally { await shell.dispose(); }
});
