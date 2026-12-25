import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, renameFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { trashCommands } from "../../src/commands/trash/index.js";

test("bundled interactive trash keeps declined files and moves confirmed files", async t => {
  const fs = createMemoryFuseFileSystem();
  const puts: string[] = [];
  const shell = new Shell({ fs }).use(trashCommands({ backend: {
    async put(path, context) { puts.push(path); await renameFusePath(context.fs, path, `/recovery${path}`); },
    async list() { assert.fail("unexpected listing"); },
    async restore() { assert.fail("unexpected restoration"); },
  } }));
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/recovery");
  const contents = new TextEncoder().encode("recoverable");
  await writeFuseFile(fs, "/a", contents);
  await writeFuseFile(fs, "/b", contents);
  const result = await shell.exec("trash-put -i /a /b", { stdin: "n\ny\n" });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [
    0, "trash-put: trash '/a'? trash-put: trash '/b'? ", "",
  ]);
  assert.deepEqual(puts, ["/b"]);
  assert.deepEqual(await readFuseFile(fs, "/a"), contents);
  assert.deepEqual(await readFuseFile(fs, "/recovery/b"), contents);
  await assert.rejects(statFusePath(fs, "/b"), { code: "ENOENT" });
});
