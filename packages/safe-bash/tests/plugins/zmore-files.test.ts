import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zmoreCommands } from "../../src/commands/zmore/index.js";

test("bundled zmore preserves file headings when stdout is redirected", async () => {
  const fs = createMemoryFuseFileSystem();
  const a = gzipSync("first\n"), b = gzipSync("second\n");
  await writeFuseFile(fs, "/a.gz", a);
  await writeFuseFile(fs, "/b.gz", b);
  const shell = new Shell({ fs }).use(zmoreCommands());
  try {
    const result = await shell.exec("zmore a.gz b.gz > output");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")),
      "::::::::::::::\na.gz\n::::::::::::::\nfirst\n::::::::::::::\nb.gz\n::::::::::::::\nsecond\n");
    assert.deepEqual(await readFuseFile(fs, "/a.gz"), new Uint8Array(a));
    assert.deepEqual(await readFuseFile(fs, "/b.gz"), new Uint8Array(b));
  } finally { await shell.dispose(); }
});
