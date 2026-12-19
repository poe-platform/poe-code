import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, renameFusePath, rmdirFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

for (const depth of [1, 16]) test(`physical pwd reuses the refreshed cwd at depth ${depth}`, async context => {
  const fs = createMemoryFuseFileSystem();
  const cwd = "/d".repeat(depth);
  await mkdirFusePath(fs, cwd, { recursive: true });
  const counts = { lookup: 0, forget: 0, getpath: 0 };
  const { lookup, forget, getpath } = fs;
  fs.lookup = async (...args) => { counts.lookup++; return lookup(...args); };
  fs.forget = async (ino, count) => { counts.forget += count; await forget(ino, count); };
  fs.getpath = async (...args) => { counts.getpath++; return getpath!(...args); };
  const shell = new Shell({ fs, cwd });
  context.after(() => shell.dispose());
  for (const iterations of [1, 100]) {
    let logicalCounts: typeof counts | undefined;
    for (const flag of ["-L", "-P"]) {
      counts.lookup = counts.forget = counts.getpath = 0;
      const result = await shell.exec(`for i in {1..${iterations}}; do pwd ${flag}; done`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `${cwd}\n`.repeat(iterations), ""]);
      assert.equal(counts.lookup, depth, "only the initial cwd pin may walk ancestors");
      assert.equal(counts.forget, counts.lookup, "execution must release every lookup");
      if (logicalCounts) assert.deepEqual(counts, logicalCounts, "physical pwd must reuse the dispatch refresh");
      else logicalCounts = { ...counts };
    }
  }
});

for (const tracked of [true, false]) test(`pwd preserves symlink paths and directory changes (getpath=${tracked})`, async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/target/child", { recursive: true });
  await symlinkFusePath(fs, "/target", "/link");
  const { getpath: ignoredGetpath, ...withoutGetpath } = fs;
  void ignoredGetpath;
  const shell = new Shell({ fs: tracked ? fs : withoutGetpath, cwd: "/link" });
  context.after(() => shell.dispose());
  const result = await shell.exec("pwd -L; pwd -P; cd child; pwd -L; pwd -P; cd /; pwd -P");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "/link\n/target\n/link/child\n/target/child\n/\n", ""]);
});

test("physical pwd follows the pinned directory after rename and path replacement", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const shell = new Shell({ fs, cwd: "/work" });
  context.after(() => shell.dispose());
  shell.register({ name: "relocate", async execute() {
    await renameFusePath(fs, "/work", "/moved");
    await mkdirFusePath(fs, "/work");
    return { exitCode: 0 };
  } });
  const result = await shell.exec("pwd -P; relocate; pwd -L; pwd -P");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "/work\n/work\n/moved\n", ""]);
});

for (const initiallyMissing of [false, true]) test(`physical pwd rejects a missing cwd (initiallyMissing=${initiallyMissing})`, async context => {
  const fs = createMemoryFuseFileSystem();
  if (!initiallyMissing) await mkdirFusePath(fs, "/work");
  const shell = new Shell({ fs, cwd: "/work" });
  context.after(() => shell.dispose());
  shell.register({ name: "remove-cwd", async execute() {
    await rmdirFusePath(fs, "/work");
    return { exitCode: 0 };
  } });
  const result = await shell.exec(initiallyMissing ? "pwd -P" : "pwd -P; remove-cwd; pwd -P");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, initiallyMissing ? "" : "/work\n",
    "pwd: error retrieving current directory: getcwd: cannot access parent directories: No such file or directory\n"]);
});
