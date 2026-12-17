import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { truncateCommands, evalSyncTruncate } from "../../src/commands/truncate/index.js";

for (const command of ["truncate -s+1 /file /missing/file", "result=$(truncate -s+1 /file /missing/file)"]) {
  test(`truncate reports partial failure without replaying writes: ${command}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(truncateCommands());
    t.after(() => shell.dispose());
    await writeFuseFile(fs, "/file", new TextEncoder().encode("hello"));
    const result = await shell.exec(command);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [
      1, "", "truncate: cannot open '/missing/file' for writing: No such file or directory\n",
    ]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/file")), "hello\0");
  });
}

test("truncate adapter declines multi-file sync calls without filesystem access", () => {
  assert.equal(evalSyncTruncate(["-s+1", "/file", "/denied"],
    () => { assert.fail("must decline before reading"); },
    () => { assert.fail("must decline before writing"); }), undefined);
});
