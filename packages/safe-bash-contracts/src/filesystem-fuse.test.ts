import { writeFuseFile, readFuseFile, renameFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { openCommandFile } from "./filesystem-descriptor.js";
import { openFileOutput } from "./filesystem-output.js";

test("command file cancellation preserves the reason passed to a pending backend open", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(1));
  const controller = new AbortController();
  const reason = Object.freeze({ code: "EPIPE" });
  let entered!: () => void;
  const pending = new Promise<void>(resolve => { entered = resolve; });
  let backendSignal: AbortSignal | undefined;
  const opening = openCommandFile({ fs: { ...fs,
    async open(_ino, options) {
      backendSignal = options?.signal;
      entered();
      return new Promise<never>((_resolve, reject) => {
        backendSignal!.addEventListener("abort", () => reject(backendSignal!.reason), { once: true });
      });
    },
  }, signal: controller.signal }, "/file", { flag: "r" });
  const rejected = assert.rejects(opening, error => error === reason);
  await pending;
  controller.abort(reason);
  try {
    await rejected;
    assert.equal(backendSignal!.reason, reason);
  } finally { await fs.destroy(); }
});

for (const acknowledged of [false, true]) test(`open cancellation survives listener retirement after release acknowledgement=${acknowledged}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(1));
  const local = new AbortController();
  const failure = new Error("release failed");
  let cleanup!: () => void | Promise<void>;
  const descriptor = await openCommandFile({
    fs: { ...fs, async release(...args) { await fs.release(...args); throw failure; } },
    signal: new AbortController().signal,
    registerCleanup(callback) { cleanup = callback; },
  }, "/file", { flag: "r", signal: local.signal });
  await assert.rejects(descriptor.release(), error => error === failure);
  if (acknowledged) assert.equal(descriptor.acknowledgeReleaseFailure(failure), true);
  local.abort(false);
  try {
    assert.equal(descriptor.acknowledgeReleaseFailure(failure), acknowledged);
    await assert.rejects(Promise.resolve().then(cleanup), error => error === false);
  } finally { await fs.destroy(); }
});

for (const route of ["descriptor", "output"] as const) {
  test(`${route} metadata guards reject changes to the retained file`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", Uint8Array.of(1));
    const context = { fs, signal: new AbortController().signal };
    const output = route === "output" ? await openFileOutput(context, "/file", { flag: "a" }) : undefined;
    const descriptor = output?.descriptor ?? await openCommandFile(context, "/file", { flag: "r", access: "readwrite" });
    try {
      const before = await descriptor.getattr();
      assert.ok(before.revision !== undefined);
      const guarded = { expected: before.revision, signal: new AbortController().signal };
      assert.equal((await descriptor.getattr(guarded)).size, 1n);
      await descriptor.write(0n, Uint8Array.of(2));
      await assert.rejects(descriptor.getattr(guarded), { code: "EAGAIN" });
      assert.equal((await descriptor.getattr()).size, 1n);
    } finally {
      if (output) await output.abort("cleanup");
      else await descriptor.release();
      await fs.destroy();
    }
  });
}

test("command redirection keeps each open offset on its retained inode", async () => {
  const backing = createMemoryFuseFileSystem();
  const fs = backing;
  const context = { fs, signal: new AbortController().signal };
  const first = await openFileOutput(context, "/file", { flag: "w" });
  const second = await openFileOutput(context, "/file", { flag: "a" });
  try {
    await first.sink.write(Uint8Array.of(1, 2));
    await second.sink.write(Uint8Array.of(3));
    await renameFusePath(backing, "/file", "/moved");
    await writeFuseFile(backing, "/file", Uint8Array.of(9));
    await first.sink.write(Uint8Array.of(4));
    await first.finish();
    await second.finish();
    assert.deepEqual(await readFuseFile(backing, "/moved"), Uint8Array.of(1, 2, 4));
    assert.deepEqual(await readFuseFile(backing, "/file"), Uint8Array.of(9));
  } finally { await first.abort("cleanup"); await second.abort("cleanup"); await fs.destroy(); }
});

test("command file ownership uses the inode core across rename and replacement", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", Uint8Array.of(1, 2, 3));
  const fs = backing;
  const cleanups: (() => void | Promise<void>)[] = [];
  const context = { fs, signal: new AbortController().signal,
    registerCleanup(cleanup: () => void | Promise<void>) { cleanups.push(cleanup); } };
  const reader = await openCommandFile(context, "/file", { flag: "r" });
  const writer = await openCommandFile(context, "/file", { flag: "r", access: "readwrite" });
  try {
    await renameFusePath(backing, "/file", "/moved");
    await writeFuseFile(backing, "/file", Uint8Array.of(9));
    assert.equal(await writer.write(1n, Uint8Array.of(4)), 1);
    assert.deepEqual(await reader.read(0n, 3), Uint8Array.of(1, 4, 3));
    assert.equal((await reader.getattr()).size, 3n);
    await assert.rejects(reader.write(0n, Uint8Array.of(8)), { code: "EBADF" });
    assert.deepEqual(await readFuseFile(backing, "/file"), Uint8Array.of(9));
  } finally {
    for (const cleanup of cleanups) await cleanup();
    await fs.destroy();
  }
});

test("command file cleanup is registered before acquisition and releases after cancellation", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", Uint8Array.of(1));
  const core = backing;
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

for (const route of ["descriptor", "caller", "output", "independent-output"] as const) {
  for (const [primary, secondary] of [[new Error("acquisition"), new Error("release")], [false, undefined], [undefined, false], [-0, null]]) {
    test(`${route} acquisition preserves ${String(primary)} and reports cleanup ${String(secondary)}`, async () => {
      const backing = createMemoryFuseFileSystem();
      await writeFuseFile(backing, "/file", Uint8Array.of(1));
      const core = backing;
      const cleanups: (() => void | Promise<void>)[] = [];
      let releases = 0;
      const fs = { ...core,
        async setattr() { throw primary; },
        async release(...args: Parameters<typeof core.release>) {
          releases++;
          await core.release(...args);
          throw secondary;
        },
      };
      const context = { fs, signal: new AbortController().signal,
        registerCleanup(cleanup: () => void | Promise<void>) { cleanups.push(cleanup); } };
      try {
        await assert.rejects(route === "output" || route === "independent-output"
          ? openFileOutput({ ...context, ...(route === "independent-output" ? { outputBudget: "independent" as const } : {}) }, "/file", { flag: "w" })
          : openCommandFile({ ...context, ...(route === "caller" ? { descriptorCleanup: "caller" as const } : {}) }, "/file", { flag: "w" }),
        reason => Object.is(reason, primary));
        assert.equal(releases, 1);
        const failures: unknown[] = [];
        for (const cleanup of cleanups) {
          try { await cleanup(); } catch (reason) { failures.push(reason); }
        }
        assert.equal(failures.length, 1);
        assert.ok(Object.is(failures[0], secondary));
        assert.equal(releases, 1);
      } finally { await core.destroy(); }
    });
  }
}

test("successful caller-owned descriptors leave cleanup with their caller", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", Uint8Array.of(1));
  const core = backing;
  const cleanups: (() => void | Promise<void>)[] = [];
  let releases = 0;
  const fs = { ...core, async release(...args: Parameters<typeof core.release>) {
    releases++; await core.release(...args);
  } };
  try {
    const descriptor = await openCommandFile({ fs, signal: new AbortController().signal, descriptorCleanup: "caller",
      registerCleanup(cleanup) { cleanups.push(cleanup); } }, "/file", { flag: "r" });
    assert.equal(cleanups.length, 0);
    await descriptor.release();
    await descriptor.release();
    assert.equal(releases, 1);
  } finally { await core.destroy(); }
});

for (const separatePriority of [false, true]) test(`caller acquisition cleanup retains cancellation priority (separate=${separatePriority})`, async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", Uint8Array.of(1));
  const core = backing;
  const controller = new AbortController(), priority = new AbortController();
  const cleanups: (() => void | Promise<void>)[] = [];
  let releases = 0;
  const fs = { ...core,
    async setattr() { controller.abort(false); throw new Error("acquisition"); },
    async release(...args: Parameters<typeof core.release>) {
      releases++; await core.release(...args); throw null;
    },
  };
  try {
    await assert.rejects(openCommandFile({ fs, signal: controller.signal, descriptorCleanup: "caller",
      ...(separatePriority ? { cleanupFailurePrioritySignal: priority.signal } : {}),
      registerCleanup(cleanup) { cleanups.push(cleanup); } }, "/file", { flag: "w" }), reason => reason === false);
    assert.equal(cleanups.length, 1);
    await assert.rejects(Promise.resolve().then(() => cleanups[0]!()), reason => reason === (separatePriority ? null : false));
    priority.abort(0);
    await assert.rejects(Promise.resolve().then(() => cleanups[0]!()), reason => reason === (separatePriority ? 0 : false));
    assert.equal(releases, 1);
  } finally { await core.destroy(); }
});

for (const exists of [false, true]) test(`command file cleanup closes admission during lookup (exists=${exists})`, async () => {
  const backing = createMemoryFuseFileSystem();
  if (exists) await writeFuseFile(backing, "/file", Uint8Array.of(1));
  const core = backing;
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
