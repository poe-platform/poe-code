import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, renameFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { trashCommands } from "../../src/commands/trash/index.js";

test("bundled trash alias moves files through the same backend as trash-put", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(trashCommands({ backend: {
    async put(path, context) { await renameFusePath(context.fs, path, `/bin${path}`); },
    async list() { assert.fail("unexpected listing"); },
    async restore() { assert.fail("unexpected restoration"); },
  } }));
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/bin");
  const contents = new TextEncoder().encode("recoverable");
  for (const command of ["trash", "trash-put"]) {
    await writeFuseFile(fs, `/${command}`, contents);
    const result = await shell.exec(`${command} -v /${command}`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [
      0, "", `${command}: trashed '/${command}'\n`,
    ]);
    assert.deepEqual(await readFuseFile(fs, `/bin/${command}`), contents);
    await assert.rejects(statFusePath(fs, `/${command}`), { code: "ENOENT" });
  }
});
