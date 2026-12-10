import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import { test } from "node:test";
import { FsError, type FuseFileSystem } from "../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

for (const source of ["probe; probe", "probe | probe", "(probe); probe", "probe & wait; probe", "invoke; probe"]) {
  test(`native filesystem scopes isolate command lifetimes: ${source}`, async context => {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/file", new Uint8Array([1]));
    const shell = new Shell({ fs: backing, backgroundJobs: true });
    context.after(() => shell.dispose());
    const scopes: FuseFileSystem[] = [];
    shell.register({ name: "probe", async execute({ fs, signal }) {
      scopes.push(fs);
      assert.equal((await statFusePath(fs, "/file", { signal })).size, 1n);
      return { exitCode: 0 };
    } });
    shell.register({ name: "invoke", execute(context) { return context.invoke!("probe", []); } });
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(scopes.length, 2);
    assert.notEqual(scopes[0], scopes[1]);
    for (const fs of scopes) await assert.rejects(fs.getattr(fs.root), error => error instanceof FsError && error.code === "EBADF");
    assert.deepEqual(await readFuseFile(backing, "/file"), new Uint8Array([1]));
  });
}

for (const failure of [undefined, false, new Error("command failed")]) {
  test(`retired scopes cannot affect a later invocation after ${String(failure)}`, async context => {
    const backing = createMemoryFuseFileSystem();
    const shell = new Shell({ fs: backing });
    context.after(() => shell.dispose());
    const scopes: FuseFileSystem[] = [];
    let first = true;
    shell.register({ name: "probe", async execute({ fs }) {
      scopes.push(fs);
      assert.equal((await fs.getattr(fs.root)).type, "directory");
      if (first) { first = false; throw failure; }
      return { exitCode: 0 };
    } });
    assert.equal((await shell.exec("probe")).exitCode, 1);
    await assert.rejects(scopes[0]!.getattr(scopes[0]!.root), error => error instanceof FsError && error.code === "EBADF");
    const result = await shell.exec("probe");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.notEqual(scopes[0], scopes[1]);
  });
}

test("one completed invocation cannot retire another invocation's active native scope", async context => {
  const backing = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: backing });
  context.after(() => shell.dispose());
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let activeFs!: FuseFileSystem;
  shell.register({ name: "hold", async execute({ fs }) {
    activeFs = fs;
    entered();
    await held;
    assert.equal((await fs.getattr(fs.root)).type, "directory");
    return { exitCode: 0 };
  } });
  shell.register({ name: "probe", async execute({ fs }) {
    assert.notEqual(fs, activeFs);
    assert.equal((await fs.getattr(fs.root)).type, "directory");
    return { exitCode: 0 };
  } });
  const running = shell.exec("hold");
  try {
    await started;
    assert.equal((await shell.exec("probe")).exitCode, 0);
    assert.equal((await activeFs.getattr(activeFs.root)).type, "directory");
  } finally { release(); await running; }
  await assert.rejects(activeFs.getattr(activeFs.root), error => error instanceof FsError && error.code === "EBADF");
});
