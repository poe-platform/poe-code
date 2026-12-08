import assert from "node:assert/strict";
import test from "node:test";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { openCommandFile } from "./filesystem-descriptor.js";
import { openFileOutput } from "./filesystem-output.js";

test("command redirection keeps each open offset on its retained inode", async () => {
  const backing = new MemoryFileSystem();
  const fs = backing.fuse!;
  const context = { fs, signal: new AbortController().signal };
  const first = await openFileOutput(context, "/file", { flag: "w" });
  const second = await openFileOutput(context, "/file", { flag: "a" });
  try {
    await first.sink.write(Uint8Array.of(1, 2));
    await second.sink.write(Uint8Array.of(3));
    await backing.rename("/file", "/moved");
    await backing.writeFile("/file", Uint8Array.of(9));
    await first.sink.write(Uint8Array.of(4));
    await first.finish();
    await second.finish();
    assert.deepEqual(await backing.readFile("/moved"), Uint8Array.of(1, 2, 4));
    assert.deepEqual(await backing.readFile("/file"), Uint8Array.of(9));
  } finally { await first.abort("cleanup"); await second.abort("cleanup"); await fs.destroy(); }
});

test("command file ownership uses the inode core across rename and replacement", async () => {
  const backing = new MemoryFileSystem();
  await backing.writeFile("/file", Uint8Array.of(1, 2, 3));
  const fs = backing.fuse!;
  const cleanups: (() => void | Promise<void>)[] = [];
  const context = { fs, signal: new AbortController().signal,
    registerCleanup(cleanup: () => void | Promise<void>) { cleanups.push(cleanup); } };
  const reader = await openCommandFile(context, "/file", { flag: "r" });
  const writer = await openCommandFile(context, "/file", { flag: "r", access: "readwrite" });
  try {
    await backing.rename("/file", "/moved");
    await backing.writeFile("/file", Uint8Array.of(9));
    assert.equal(await writer.write(1n, Uint8Array.of(4)), 1);
    assert.deepEqual(await reader.read(0n, 3), Uint8Array.of(1, 4, 3));
    assert.equal((await reader.getattr()).size, 3n);
    await assert.rejects(reader.write(0n, Uint8Array.of(8)), { code: "EBADF" });
    assert.deepEqual(await backing.readFile("/file"), Uint8Array.of(9));
  } finally {
    for (const cleanup of cleanups) await cleanup();
    await fs.destroy();
  }
});

test("command file cleanup is registered before acquisition and releases after cancellation", async () => {
  const backing = new MemoryFileSystem();
  await backing.writeFile("/file", Uint8Array.of(1));
  const core = backing.fuse!;
  const controller = new AbortController();
  let cleanup: (() => void | Promise<void>) | undefined;
  let released = 0;
  const fs = { ...core,
    async open(...args: Parameters<typeof core.open>) {
      assert.ok(cleanup);
      const handle = await core.open(...args);
      controller.abort("cancelled");
      return handle;
    },
    async release(...args: Parameters<typeof core.release>) { released++; await core.release(...args); },
  };
  try {
    await assert.rejects(openCommandFile({ fs, signal: controller.signal,
      registerCleanup(callback) { cleanup = callback; } }, "/file", { flag: "r" }), reason => reason === "cancelled");
    assert.equal(released, 1);
    await assert.rejects(Promise.resolve().then(() => cleanup!()), reason => reason === "cancelled");
    assert.equal(released, 1);
  } finally { await core.destroy(); }
});

for (const exists of [false, true]) test(`command file cleanup closes admission during lookup (exists=${exists})`, async () => {
  const backing = new MemoryFileSystem();
  if (exists) await backing.writeFile("/file", Uint8Array.of(1));
  const core = backing.fuse!;
  const controller = new AbortController();
  let cleanup!: () => void | Promise<void>;
  let entered!: () => void, resume!: () => void;
  const pending = new Promise<void>(resolve => { entered = resolve; });
  const resumed = new Promise<void>(resolve => { resume = resolve; });
  let dispatched = 0;
  const fs = { ...core,
    async lookup(...args: Parameters<typeof core.lookup>) {
      entered(); await resumed; return core.lookup(...args);
    },
    async open(...args: Parameters<typeof core.open>) { dispatched++; return core.open(...args); },
    async create(...args: Parameters<NonNullable<typeof core.create>>) { dispatched++; return core.create!(...args); },
  };
  const opening = openCommandFile({ fs, signal: controller.signal,
    registerCleanup(callback) { cleanup = callback; } }, "/file", { flag: "a" });
  const rejected = assert.rejects(opening, { code: "EBADF" });
  await pending;
  let closed = false;
  const closing = Promise.resolve(cleanup()).then(() => { closed = true; });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(closed, false);
  resume();
  try {
    await closing; await rejected;
    assert.equal(dispatched, 0);
    assert.equal(controller.signal.aborted, false);
  } finally { await core.destroy(); }
});
