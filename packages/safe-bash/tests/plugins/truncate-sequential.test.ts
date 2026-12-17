import assert from "node:assert/strict";
import { test } from "node:test";
import { createFsFromVolume, Volume } from "memfs";
import { readFuseFile, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { evalSyncTruncate, truncateCommands } from "../../src/commands/truncate/index.js";

test("published truncate shortcut defers aliased operands without side effects", () => {
  const fs = createFsFromVolume(Volume.fromJSON({ "/file": "abcde" }));
  fs.symlinkSync("/file", "/alias");
  assert.equal(evalSyncTruncate(["-s+1", "/file", "/alias"],
    path => fs.readFileSync(path) as Buffer,
    (path, bytes) => { fs.writeFileSync(path, bytes); return true; }), undefined);
  assert.equal(fs.readFileSync("/file", "utf8"), "abcde");
});

test("truncate shell plugin applies repeated and aliased operands in order", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(truncateCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/file", Uint8Array.of(1, 2, 3, 4, 5));
  await symlinkFusePath(fs, "/file", "/alias");
  const result = await shell.exec("truncate -s+1 /file /file /alias");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  assert.deepEqual(await readFuseFile(fs, "/file"), Uint8Array.of(1, 2, 3, 4, 5, 0, 0, 0));
});
