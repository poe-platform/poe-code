import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cpCommands } from "../../src/commands/cp/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled cp preserves newly created parent metadata through Shell", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/a/b", { recursive: true });
  await mkdirFusePath(fs, "/work/output");
  await writeFuseFile(fs, "/work/a/b/f", new TextEncoder().encode("copied"));
  await setattrFusePath(fs, "/work/a/b", { mode: 0o551, atimeNs: 3000000000n, mtimeNs: 4000000000n });
  const source = await statFusePath(fs, "/work/a/b");
  const shell = new Shell({ fs, cwd: "/work" }).use(cpCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("cp -p --parents a/b/f output");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  const copied = await statFusePath(fs, "/work/output/a/b");
  assert.equal(copied.mode! & 0o7777, 0o551);
  assert.equal(copied.atimeNs, source.atimeNs);
  assert.equal(copied.mtimeNs, source.mtimeNs);
  assert.equal(copied.uid, source.uid);
  assert.equal(copied.gid, source.gid);
  assert.deepEqual(await readFuseFile(fs, "/work/output/a/b/f"), new TextEncoder().encode("copied"));
});
