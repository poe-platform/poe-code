import { readFuseDirectory, readFuseFileStream, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { readFuseFile, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { collectBytes, FsError, toByteSource } from "../../../src/contracts/index.js";
import type { ByteSource } from "../../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";

function wrapped(backend: FuseFileSystem, overrides: Partial<FuseFileSystem>): FuseFileSystem {
  return new Proxy(backend, {
    get(target, property) {
      if (Object.hasOwn(overrides, property)) return Reflect.get(overrides, property);
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<Value>((complete, fail) => { resolve = complete; reject = fail; });
  return { promise, resolve, reject };
}

for (const length of [0, 4099]) {
  for (const reverse of [false, true]) {
    test(`cross-mount streamed copy: ${length} bytes, reverse=${reverse}`, async () => {
      const origin = createMemoryFuseFileSystem();
      const target = createMemoryFuseFileSystem();
      const bytes = Uint8Array.from({ length }, (unused, index) => index % 256);
      await writeFuseFile(origin, "/source", bytes);
      const reader = wrapped(origin, { async readFile() { assert.fail("no buffered read fallback"); } });
      const writer = wrapped(target, { async writeFile() { assert.fail("no buffered write fallback"); } });
      const mount = createMountFuseFileSystem([{path:'/',core:reverse ? writer : reader,readOnly:false},{path:"/disk",core:reverse ? reader : writer,readOnly:false}]);
      const source = reverse ? "/disk/source" : "/source";
      const destination = reverse ? "/copy" : "/disk/copy";
      await mount.copyFile(source, destination);
      assert.deepEqual(await readFuseFile(target, "/copy"), bytes);
      assert.deepEqual(await readFuseFile(origin, "/source"), bytes);
      assert.equal(mount.capabilities.atomicRename, false);
      await assert.rejects(mount.copyFile(source, destination, { exclusive: true }), { code: "EEXIST" });
      await assert.rejects(mount.rename(source, destination), { code: "EXDEV" });
    });
  }
}

test("cross-mount buffered fallback omits implicit limits and unsupported mode and forwards cancellation", async () => {
  const root = createMemoryFuseFileSystem();
  const disk = createMemoryFuseFileSystem();
  const controller = new AbortController();
  await writeFuseFile(root, "/source", new Uint8Array([0, 255]));
  const mount = createMountFuseFileSystem([{path:'/',core:wrapped(root, {
      capabilities: { streamingRead: false },
      async readFile(path, options) {
        assert.equal(Object.hasOwn(options ?? {}, "maxBytes"), false);
        assert.equal(options?.signal, controller.signal);
        return readFuseFile(root, path, options);
      },
    }),readOnly:false},{path:"/disk",core:wrapped(disk, {
      capabilities: { streamingWrite: false, permissions: false, atomicRename: false },
      async writeFile(path, bytes, options) {
        assert.equal(options?.mode, undefined);
        assert.equal(options?.signal, controller.signal);
        await disk.writeFile(path, bytes, options);
      },
    }),readOnly:false}]);
  await mount.copyFile("/source", "/disk/copy", { signal: controller.signal });
  assert.deepEqual(await readFuseFile(disk, "/copy"), new Uint8Array([0, 255]));
  assert.equal(mount.capabilities.atomicRename, false);
});

test("cross-mount writer error keeps partial effects, global metadata, and original cause", async () => {
  const root = createMemoryFuseFileSystem();
  const disk = createMemoryFuseFileSystem();
  await writeFuseFile(root, "/source", new Uint8Array([1, 2]));
  const failure = new FsError("ENOSPC", { path: "/copy", syscall: "writeStream" });
  let returned = 0;
  const source: ByteSource = { [Symbol.asyncIterator]() { return {
    async next() { return { done: false as const, value: new Uint8Array([1]) }; },
    async return() { returned++; throw new Error("cleanup failed"); },
  }; } };
  const mount = createMountFuseFileSystem([{path:'/',core:wrapped(root, { readStream: () => source }),readOnly:false},{path:"/disk",core:wrapped(disk, { async writeStream(path, input) {
      const first = await input[Symbol.asyncIterator]().next();
      assert.equal(first.done, false);
      await disk.writeFile(path, first.value);
      throw failure;
    } }),readOnly:false}]);
  await assert.rejects(mount.copyFile("/source", "/disk/copy"), (error: unknown) => {
    assert.ok(error instanceof FsError);
    assert.equal(error.code, "ENOSPC");
    assert.equal(error.path, "/source");
    assert.equal(error.dest, "/disk/copy");
    assert.equal(error.syscall, "copyFile");
    assert.equal(error.cause, failure);
    return true;
  });
  assert.equal(returned, 1);
  assert.deepEqual(await readFuseFile(disk, "/copy"), new Uint8Array([1]));
  assert.deepEqual(await readFuseFile(root, "/source"), new Uint8Array([1, 2]));
});

for (const existing of [false, true]) for (const cancel of [false, true]) {
  test(`cross-mount source admission preserves destination: existing=${existing}, cancel=${cancel}`, async () => {
    const root = createMemoryFuseFileSystem(), disk = createMemoryFuseFileSystem();
    const original = new Uint8Array([7, 0, 255]);
    await writeFuseFile(root, "/source", new Uint8Array([1]));
    if (existing) await writeFuseFile(disk, "/copy", original);
    const controller = new AbortController();
    const reason = new FsError("ENOTSUP", { path: "/source", syscall: "readStream" });
    let returned = 0, writes = 0;
    const mount = createMountFuseFileSystem([{path:'/',core:wrapped(root, { readStream: () => ({ [Symbol.asyncIterator]() { return {
        async next(): Promise<IteratorResult<Uint8Array>> {
          if (cancel) controller.abort(reason);
          throw reason;
        },
        async return() { returned++; return { done: true as const, value: undefined }; },
      }; } }) }),readOnly:false},{path:"/disk",core:wrapped(disk, { async writeStream(path, input, options) {
        writes++;
        await disk.writeStream(path, input, options);
      } }),readOnly:false}]);
    await assert.rejects(mount.copyFile("/source", "/disk/copy", { signal: controller.signal }), error => {
      if (cancel) return error === reason;
      assert.ok(error instanceof FsError);
      assert.equal(error.code, "ENOTSUP");
      assert.equal(error.path, "/source");
      assert.equal(error.dest, "/disk/copy");
      assert.equal(error.syscall, "copyFile");
      assert.equal(error.cause, reason);
      return true;
    });
    assert.equal(returned, 1);
    assert.equal(writes, 0);
    if (existing) assert.deepEqual(await readFuseFile(disk, "/copy"), original);
    else await assert.rejects(statFusePath(disk, "/copy"), { code: "ENOENT" });
    assert.deepEqual((await readFuseDirectory(disk, "/")).map(entry => entry.name), existing ? ["copy"] : []);
  });
}

test("cross-mount empty source replaces existing content after source admission", async () => {
  const root = createMemoryFuseFileSystem(), disk = createMemoryFuseFileSystem();
  await writeFuseFile(root, "/source", new Uint8Array());
  await writeFuseFile(disk, "/copy", new Uint8Array([7, 0, 255]));
  await createMountFuseFileSystem([{path:'/',core:root,readOnly:false},{path:"/disk",core:disk,readOnly:false}]).copyFile("/source", "/disk/copy");
  assert.deepEqual(await readFuseFile(disk, "/copy"), new Uint8Array());
  assert.deepEqual((await readFuseDirectory(disk, "/")).map(entry => entry.name), ["copy"]);
});

test("cross-mount later source failure preserves the transferred prefix and closes once", async () => {
  const root = createMemoryFuseFileSystem(), disk = createMemoryFuseFileSystem();
  const original = new Uint8Array([1, 2]), prefix = new Uint8Array([0, 255]);
  await writeFuseFile(root, "/source", original);
  await writeFuseFile(disk, "/copy", new Uint8Array([7]));
  const reason = new FsError("EIO", { path: "/source", syscall: "readStream" });
  let returned = 0;
  const mount = createMountFuseFileSystem([{path:'/',core:wrapped(root, { readStream: () => (async function* () {
      try { yield prefix; throw reason; }
      finally { returned++; }
    })() }),readOnly:false},{path:"/disk",core:disk,readOnly:false}]);
  await assert.rejects(mount.copyFile("/source", "/disk/copy"), error => {
    assert.ok(error instanceof FsError);
    assert.equal(error.code, "EIO");
    assert.equal(error.path, "/source");
    assert.equal(error.dest, "/disk/copy");
    assert.equal(error.syscall, "copyFile");
    assert.equal(error.cause, reason);
    return true;
  });
  assert.equal(returned, 1);
  assert.deepEqual(await readFuseFile(disk, "/copy"), prefix);
  assert.deepEqual(await readFuseFile(root, "/source"), original);
});

test("heterogeneous streams remain conditional and selected unsupported paths fail before input", async () => {
  const root = createMemoryFuseFileSystem();
  const limited = createMemoryFuseFileSystem();
  await writeFuseFile(limited, "/file", new Uint8Array([1]));
  let called = false;
  const mount = createMountFuseFileSystem([{path:'/',core:root,readOnly:false},{path:"/limited",core:wrapped(limited, {
    capabilities: { streamingRead: false, streamingWrite: false, atomicRename: false },
    readStream() { called = true; throw new FsError("EIO"); },
    async writeStream() { called = true; throw new FsError("EIO"); },
  }),readOnly:false}]);
  assert.equal(Object.hasOwn(mount.capabilities, "streamingRead"), false);
  assert.equal(Object.hasOwn(mount.capabilities, "streamingWrite"), false);
  await writeFuseFile(mount, "/valid", toByteSource(new Uint8Array([0, 255])));
  assert.deepEqual(await collectBytes(readFuseFileStream(mount, "/valid"), { maxBytes: 2 }), new Uint8Array([0, 255]));
  await assert.rejects(collectBytes(readFuseFileStream(mount, "/limited/file"), { maxBytes: 2 }), { code: "ENOTSUP" });
  const source = (async function* () { assert.fail("unsupported writer consumed input"); yield new Uint8Array(); })();
  await assert.rejects(writeFuseFile(mount, "/limited/file", source), { code: "ENOTSUP" });
  assert.equal(called, false);
});

test("mount aborts a blocked read and observes late reader rejection", { timeout: 2000 }, async () => {
  const root = createMemoryFuseFileSystem();
  await writeFuseFile(root, "/file", new Uint8Array([1]));
  const started = deferred<void>();
  const pending = deferred<IteratorResult<Uint8Array>>();
  let returned = 0;
  const mount = createMountFuseFileSystem([{path:'/',core:wrapped(root, { readStream: () => ({ [Symbol.asyncIterator]() { return {
    next() { started.resolve(); return pending.promise; },
    async return() { returned++; return { done: true as const, value: undefined }; },
  }; } }) }),readOnly:false}]);
  const controller = new AbortController();
  const reading = readFuseFileStream(mount, "/file", { signal: controller.signal })[Symbol.asyncIterator]().next();
  await started.promise;
  const reason = new Error("cancel mounted reader");
  controller.abort(reason);
  await assert.rejects(reading, (error: unknown) => error === reason);
  await Promise.resolve();
  assert.equal(returned, 1);
  pending.reject(new Error("late provider error"));
  await new Promise<void>((resolve) => setImmediate(resolve));
});

const copyReasons: readonly { label: string; reason: unknown }[] = [
  { label: "undefined", reason: undefined }, { label: "null", reason: null },
  { label: "false", reason: false }, { label: "zero", reason: 0 },
  { label: "empty", reason: "" }, { label: "NaN", reason: NaN },
  { label: "FsError", reason: new FsError("ENOSPC", { path: "/provider/source" }) },
  { label: "object", reason: { writer: true } },
];

for (const primary of [false, true]) {
  for (const [index, { label, reason }] of copyReasons.entries()) {
    test(`mount copy cleanup characterization: primary=${primary}, ${label}`, { timeout: 2000 }, async () => {
      const root = createMemoryFuseFileSystem(), disk = createMemoryFuseFileSystem();
      await writeFuseFile(root, "/source", new Uint8Array([1, 2]));
      const entered = deferred<void>(), release = deferred<void>();
      const secondary = primary ? copyReasons[(index + 1) % copyReasons.length]!.reason : reason;
      let returns = 0, settled = false;
      const source: ByteSource = { [Symbol.asyncIterator]() { return {
        async next() { return { done: false, value: new Uint8Array([1]) }; },
        async return() { returns++; entered.resolve(); await release.promise; throw secondary; },
      }; } };
      const mount = createMountFuseFileSystem([{path:'/',core:wrapped(root, { readStream: () => source }),readOnly:false},{path:"/disk",core:wrapped(disk, { async writeStream(path, input) {
          const first = await input[Symbol.asyncIterator]().next();
          assert.equal(first.done, false);
          await disk.writeFile(path, first.value);
          if (primary) throw reason;
        } }),readOnly:false}]);
      const operation = mount.copyFile("/source", "/disk/copy");
      void operation.then(() => { settled = true; }, () => { settled = true; });
      try {
        await entered.promise;
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.equal(settled, false);
        assert.equal(returns, 1);
        release.resolve();
        await assert.rejects(operation, error => {
          assert.ok(error instanceof FsError);
          assert.equal(error.code, reason instanceof FsError ? reason.code : "EIO");
          assert.equal(error.path, "/source");
          assert.equal(error.dest, "/disk/copy");
          assert.equal(error.syscall, "copyFile");
          assert.equal(Object.is(error.cause, reason), true);
          return true;
        });
        assert.equal(returns, 1);
        assert.deepEqual(await readFuseFile(disk, "/copy"), new Uint8Array([1]));
        assert.deepEqual(await readFuseFile(root, "/source"), new Uint8Array([1, 2]));
      } finally { release.resolve(); await operation.catch(() => {}); }
    });
  }
}

for (const primary of [false, true]) {
  for (const rejectCleanup of [false, true]) {
    test(`mount copy cleanup characterization: late abort, primary=${primary}, reject=${rejectCleanup}`, { timeout: 2000 }, async () => {
      const root = createMemoryFuseFileSystem(), disk = createMemoryFuseFileSystem();
      await writeFuseFile(root, "/source", new Uint8Array([1, 2]));
      const entered = deferred<void>(), release = deferred<void>();
      const controller = new AbortController();
      let returns = 0, cleaned = false;
      let cleanup: Promise<IteratorResult<Uint8Array>> | undefined;
      const source: ByteSource = { [Symbol.asyncIterator]() { return {
        async next() { return { done: false, value: new Uint8Array([1]) }; },
        return() {
          returns++;
          cleanup = (async () => {
            entered.resolve(); await release.promise; cleaned = true;
            if (rejectCleanup) throw new Error("late reader cleanup");
            return { done: true as const, value: undefined };
          })();
          return cleanup;
        },
      }; } };
      const mount = createMountFuseFileSystem([{path:'/',core:wrapped(root, { readStream: () => source }),readOnly:false},{path:"/disk",core:wrapped(disk, { async writeStream(path, input) {
          const first = await input[Symbol.asyncIterator]().next();
          await disk.writeFile(path, first.value);
          if (primary) throw 0;
        } }),readOnly:false}]);
      const operation = mount.copyFile("/source", "/disk/copy", { signal: controller.signal });
      void operation.catch(() => {});
      try {
        await entered.promise;
        controller.abort(false);
        await assert.rejects(operation, error => {
          if (!primary) return Object.is(error, controller.signal.reason);
          assert.ok(error instanceof FsError);
          assert.equal(error.path, "/source");
          assert.equal(error.dest, "/disk/copy");
          assert.equal(error.syscall, "copyFile");
          assert.equal(Object.is(error.cause, 0), true);
          return true;
        });
        assert.equal(cleaned, false);
        assert.equal(returns, 1);
      } finally { release.resolve(); await operation.catch(() => {}); await cleanup?.catch(() => {}); }
      assert.equal(cleaned, true);
      assert.deepEqual(await readFuseFile(disk, "/copy"), new Uint8Array([1]));
    });
  }
}
