import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, renameFusePath, writeFuseFile, mkdirFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { trashCommands } from "../../src/commands/trash/index.js";

test("bundled trash-put preserves a denied file and trashes the following file", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(trashCommands({ backend: {
    async put(path, command) {
      if (path === "/denied") throw new Error("permission denied: /denied");
      await renameFusePath(command.fs, path, `/bin${path}`);
    },
    async list() { return []; },
    async restore() { assert.fail("unexpected restore"); },
  } }));
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/bin");
  const contents = new TextEncoder().encode("recoverable");
  await writeFuseFile(fs, "/denied", contents);
  await writeFuseFile(fs, "/later", contents);

  const result = await shell.exec("trash-put -v /denied /later");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [
    74, "", "trash-put: permission denied: /denied\ntrash-put: trashed '/later'\n",
  ]);
  assert.deepEqual(await readFuseFile(fs, "/denied"), contents);
  assert.deepEqual(await readFuseFile(fs, "/bin/later"), contents);
  await assert.rejects(statFusePath(fs, "/later"), { code: "ENOENT" });
});
