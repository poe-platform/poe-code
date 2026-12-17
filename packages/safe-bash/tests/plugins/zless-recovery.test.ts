import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zlessCommands } from "../../src/commands/zless/index.js";

test("bundled zless retains damaged log text and reads the next operand", async () => {
  const fs = createMemoryFuseFileSystem();
  const damaged = gzipSync("recovered\n");
  damaged[damaged.length - 8]! ^= 1;
  await writeFuseFile(fs, "/damaged.gz", damaged);
  await writeFuseFile(fs, "/healthy.gz", gzipSync("healthy\n"));
  const shell = new Shell({ fs }).use(zlessCommands());
  try {
    const result = await shell.exec("zless /damaged.gz /healthy.gz");
    assert.equal(result.stdout, "recovered\nhealthy\n");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stderr, /gzip: \/damaged.gz: incorrect data check/);
    assert.deepEqual(await readFuseFile(fs, "/damaged.gz"), new Uint8Array(damaged));
  } finally { await shell.dispose(); }
});
