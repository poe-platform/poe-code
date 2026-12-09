import assert from "node:assert/strict";
import { test } from "vitest";
import type { FsOptions, FuseFileSystem, FuseInode, FuseFileHandle } from "../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
const bytes = (value: string) => new TextEncoder().encode(value);
type Fixture = { fs: FuseFileSystem; ino: FuseInode; fh: FuseFileHandle; options: FsOptions };
const calls: [keyof FuseFileSystem, (fixture: Fixture) => Promise<unknown>][] = [
  ["mkdir", ({ fs, options }) => fs.mkdir!(fs.root, bytes("new"), 0o700, options)],
  ["create", ({ fs, options }) => fs.create!(fs.root, bytes("new"), { ...options, flag: "wx" })],
  ["createAnonymous", ({ fs, options }) => fs.createAnonymous!(fs.root, 0o600, options)],
  ["symlink", ({ fs, options }) => fs.symlink!(fs.root, bytes("new"), bytes("target"), options)],
  ["publishSymlink", ({ fs, options }) => fs.publishSymlink!(fs.root, bytes("new"), bytes("target"), { ...options, expected: null })],
  ["publish", ({ fs, options }) => fs.publish!(fs.root, bytes("new"), (async function* () { yield bytes("content"); })(), { ...options, expected: null })],
  ["rename", ({ fs, options }) => fs.rename!(fs.root, bytes("file"), fs.root, bytes("new"), options)],
  ["link", ({ fs, ino, options }) => fs.link!(ino, fs.root, bytes("new"), options)],
  ["setattr", ({ fs, ino, options }) => fs.setattr!(ino, { mode: 0o600 }, undefined, options)],
  ["unlink", ({ fs, options }) => fs.unlink!(fs.root, bytes("file"), options)],
  ["rmdir", ({ fs, options }) => fs.rmdir!(fs.root, bytes("dir"), options)],
  ["removeRecursive", ({ fs, options }) => fs.removeRecursive!(fs.root, bytes("dir"), options)],
  ["removeTree", async ({ fs, ino, options }) => fs.removeTree!(fs.root, bytes("file"), { ...options, expected: (await fs.getattr(ino)).revision! })],
  ["checkTreeCleanup", ({ fs, ino, options }) => fs.checkTreeCleanup!({ async close() {}, async remove() {} }, ino, options)],
  ["prepareTreeCleanup", ({ fs, ino, options }) => fs.prepareTreeCleanup!(fs.root, bytes("file"), ino, options)],
  ["checkEntries", ({ fs, options }) => fs.checkEntries!(options)],
  ["trashPut", ({ fs, options }) => fs.trashPut!(fs.root, bytes("file"), options)],
  ["trashRestore", ({ fs, options }) => fs.trashRestore!(fs.root, "item", options)],
  ["write", ({ fs, ino, fh, options }) => fs.write!(ino, fh, 0n, bytes("new"), options)],
  ["append", ({ fs, ino, fh, options }) => fs.append!(ino, fh, bytes("new"), options)],
  ["flush", ({ fs, ino, fh, options }) => fs.flush!(ino, fh, options)],
  ["fsync", ({ fs, ino, fh, options }) => fs.fsync!(ino, fh, false, options)],
];
for (const [method, call] of calls) for (const withCaller of [false, true]) test(`destroy cancels pending ${method}, caller signal=${withCaller}`, async () => {
  const backing = createMemoryFuseFileSystem();
  const seed = await backing.create!(backing.root, bytes("file"), { flag: "wx", access: "readwrite" });
  await backing.release(seed.ino, seed.fh); await backing.forget(seed.ino, 1);
  const caller = new AbortController();
  let entered!: () => void, stop!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  let observed: AbortSignal | undefined;
  // Override before view creation so every optional method is advertised.
  Reflect.set(backing, method, async (...args: unknown[]) => {
    observed = (args.at(-1) as FsOptions).signal;
    entered();
    return new Promise<never>((_resolve, reject) => {
      stop = () => reject(observed?.reason ?? new Error("fixture cleanup"));
      if (observed?.aborted) stop();
      else observed?.addEventListener("abort", stop, { once: true });
    });
  });
  const fs = createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }]);
  const file = await fs.lookup(fs.root, bytes("file"));
  const fh = await fs.open(file.ino, { access: "readwrite" });
  const pending = call({ fs, ino: file.ino, fh, options: withCaller ? { signal: caller.signal } : {} });
  const rejection = assert.rejects(pending);
  await ready;
  const destruction = fs.destroy();
  await new Promise<void>(resolve => setImmediate(resolve));
  const cancelled = observed?.aborted === true;
  if (!cancelled) stop();
  await Promise.all([destruction, rejection]);
  assert.equal(caller.signal.aborted, false, "destroy must not abort the borrowed caller controller");
  await backing.destroy();
  assert.equal(cancelled, true, "destroy must cancel the admitted backing operation");
});

for (const fail of [false, true]) test(`explicit restoration shares completion with destruction (failure=${fail})`, async () => {
  const failure = new Error('backing restoration failed');
  const core = createMemoryFuseFileSystem();
  const mkdir = core.mkdir!;
  let destruction: Promise<void> | undefined, calls = 0;
  core.mkdir = async (...args) => {
    const created = await mkdir(...args);
    return {...created, modeRestore: {async restore() {
      calls++;
      destruction = fs.destroy();
      let settled = false;
      destruction.then(() => { settled = true; }, () => { settled = true; });
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(settled, false);
      await created.modeRestore!.restore();
      if (fail) throw failure;
    }}};
  };
  const fs = createMountFuseFileSystem([{path: '/', core, readOnly: false}]);
  const directory = await fs.mkdir!(fs.root, bytes('dir'), 0o700, {restoreMode: 0o500});
  if (fail) {
    await assert.rejects(directory.modeRestore!.restore(), error => error === failure);
    await assert.rejects(destruction!, error => error === failure);
    await assert.rejects(directory.modeRestore!.restore(), error => error === failure);
  } else {
    await directory.modeRestore!.restore();
    await destruction;
    await directory.modeRestore!.restore();
  }
  assert.equal(calls, 1);
  const retained = await core.lookup(core.root, bytes('dir'));
  assert.equal((await core.getattr(retained.ino)).mode! & 0o7777, 0o500);
  await core.forget(retained.ino, 1);
  await core.destroy();
});

