import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { dfCommands } from "../../src/commands/df/index.js";

test("bundled df stops directory reads at its traversal budget and closes the handle", async t => {
  const fs = createMemoryFuseFileSystem();
  for (let index = 0; index < 8; index++) await writeFuseFile(fs, `/file${index}`, new Uint8Array());
  let reads = 0, closes = 0;
  const readdir = fs.readdir.bind(fs), releasedir = fs.releasedir.bind(fs);
  fs.readdir = async (ino, handle, offset, maximum, options) => {
    if (maximum > 0) reads++;
    return readdir(ino, handle, offset, Math.min(maximum, 1), options);
  };
  fs.releasedir = async (...args) => {
    closes++;
    return releasedir(...args);
  };
  const shell = new Shell({ fs }).use(dfCommands({ limits: { maxVisitedEntries: 1 } }));
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec("df /");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "df: visited entry budget exceeded\n");
  // The shell filesystem can prefetch the bounded mount allowance as well.
  assert.ok(reads > 0 && reads <= 5, `read ${reads} entries`);
  assert.equal(closes, 1);
});
