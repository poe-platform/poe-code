import { readFuseDirectory, readFuseFile, readFuseFileStream } from "@poe-code/safe-fs/runtime-core";
import { type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { collectBytes, FsError } from "../../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { openRealFuseFileSystem } from "../../../src/fs/real/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";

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
  test(`readonly real streams preserve ${length} binary bytes and ranges without readFile`, async (context) => {
    const root = await mkdtemp(fileURLToPath(new URL(".real-stream-", import.meta.url)));
    context.after(() => rm(root, { recursive: true, force: true }));
    const real = await openRealFuseFileSystem(root);
    context.after(() => real.destroy());
    const bytes = Uint8Array.from({ length }, (unused, index) => index % 256);
    await writeFuseFile(real, "/file", bytes);
    const readonly = createReadOnlyFuseFileSystem(wrapped(real, {
      read(ino, fh, offset, count, options) {
        assert.ok(count <= 17, "stream must issue bounded positioned reads");
        return real.read(ino, fh, offset, count, options);
      },
    }));
    context.after(() => readonly.destroy());
    assert.deepEqual(await collectBytes(readFuseFileStream(readonly, "/file", { chunkSize: 17 }), { maxBytes: length }), bytes);
    assert.deepEqual(await collectBytes(readFuseFileStream(readonly, "/file", { start: 1, endExclusive: 33, chunkSize: 7 }), { maxBytes: 32 }), bytes.slice(1, 33));
    let consumed = false;
    const source = (async function* () { consumed = true; yield bytes; })();
    await assert.rejects(readonly.publish!(readonly.root, Buffer.from("missing"), source, { expected: null, signal: AbortSignal.abort("stop") }), { code: "EROFS" });
    assert.equal(consumed, false);
    assert.deepEqual(await readFuseFile(real, "/file"), bytes);
    assert.deepEqual((await readFuseDirectory(real, "/")).map(entry => Buffer.from(entry.name).toString()), ["file"]);
  });
}

test("readonly preserves conditional mounted streaming without claiming universal support", async () => {
  const root = createMemoryFuseFileSystem();
  await writeFuseFile(root, "/file", new Uint8Array([0, 255]));
  const limited = wrapped(createMemoryFuseFileSystem(), { async read() { throw new FsError("ENOTSUP"); } });
  await writeFuseFile(limited, "/file", new Uint8Array([1]));
  const readonly = createReadOnlyFuseFileSystem(createMountFuseFileSystem([{path:'/',core:root,readOnly:false},{path:"/limited",core:limited,readOnly:false}]));
  assert.deepEqual(await collectBytes(readFuseFileStream(readonly, "/file"), { maxBytes: 2 }), new Uint8Array([0, 255]));
  await assert.rejects(collectBytes(readFuseFileStream(readonly, "/limited/file"), { maxBytes: 2 }), { code: "ENOTSUP" });
});

test("readonly abort closes a blocked iterator and observes late next and cleanup rejections", { timeout: 2000 }, async () => {
  const started = deferred<void>();
  const pending = deferred<Uint8Array>();
  const released = deferred<void>();
  const cleanup = deferred<void>();
  const storage = createMemoryFuseFileSystem();
  await writeFuseFile(storage, "/file", Uint8Array.of(255));
  let returned = 0;
  const readonly = createReadOnlyFuseFileSystem(wrapped(storage, {
    async read() { started.resolve(); return pending.promise; },
    async release(ino, fh) {
      returned++;
      await storage.release(ino, fh);
      released.resolve();
      return cleanup.promise;
    },
  }));
  const controller = new AbortController();
  const iterator = readFuseFileStream(readonly, "/file", { signal: controller.signal })[Symbol.asyncIterator]();
  const reading = iterator.next();
  await started.promise;
  const reason = new Error("cancel reader");
  controller.abort(reason);
  const rejected = assert.rejects(reading, (error: unknown) => error === reason);
  pending.reject(new Error("late read failure"));
  await released.promise;
  cleanup.reject(new Error("late cleanup failure"));
  await rejected;
  assert.equal(returned, 1);
});

test("readonly preserves original stream errors even when cleanup also fails", async () => {
  const failure = new FsError("EIO", { syscall: "remoteRead", path: "/provider/file" });
  let returned = 0;
  const storage = createMemoryFuseFileSystem();
  await writeFuseFile(storage, "/file", Uint8Array.of(255));
  const readonly = createReadOnlyFuseFileSystem(wrapped(storage, {
    async read() { throw failure; },
    async release(ino, fh) { returned++; await storage.release(ino, fh); throw new Error("cleanup failed"); },
  }));
  await assert.rejects(collectBytes(readFuseFileStream(readonly, "/file"), { maxBytes: 1 }), (error: unknown) => error === failure);
  assert.equal(returned, 1);
});

test("readonly consumer return reports cleanup failure without reading ahead", async () => {
  const failure = new Error("close failed");
  let reads = 0;
  const storage = createMemoryFuseFileSystem();
  await writeFuseFile(storage, "/file", Uint8Array.of(255));
  const readonly = createReadOnlyFuseFileSystem(wrapped(storage, {
    async read() { reads++; return Uint8Array.of(255); },
    async release(ino, fh) { await storage.release(ino, fh); throw failure; },
  }));
  const iterator = readFuseFileStream(readonly, "/file")[Symbol.asyncIterator]();
  assert.deepEqual((await iterator.next()).value, new Uint8Array([255]));
  assert.equal(reads, 1);
  await assert.rejects(iterator.return(undefined), (error: unknown) => error === failure);
  assert.equal(reads, 1);
});
