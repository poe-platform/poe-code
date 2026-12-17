import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zmoreCommands } from "../../src/commands/zmore/index.js";

test("bundled zmore retains corrupt output, pages diagnostics, and continues", async () => {
  const fs = createMemoryFuseFileSystem();
  const damaged = gzipSync("prefix\n");
  damaged[damaged.length - 8]! ^= 1;
  await writeFuseFile(fs, "/bad.gz", damaged);
  await writeFuseFile(fs, "/good.gz", gzipSync("later\n"));
  const shell = new Shell({ fs }).use(zmoreCommands());
  try {
    const result = await shell.exec("zmore /bad.gz /missing.gz /good.gz");
    assert.equal(result.stdout, "::::::::::::::\n/bad.gz\n::::::::::::::\nprefix\n" +
      "\ngzip: /bad.gz: invalid compressed data--crc error\n" +
      "::::::::::::::\n/missing.gz\n::::::::::::::\ngzip: /missing.gz: No such file or directory\n" +
      "::::::::::::::\n/good.gz\n::::::::::::::\nlater\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/bad.gz"), new Uint8Array(damaged));
  } finally { await shell.dispose(); }
});
