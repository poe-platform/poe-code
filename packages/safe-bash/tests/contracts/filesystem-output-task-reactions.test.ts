import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { FsError, type InvocationCleanup } from "../../src/contracts/index.js";
import { openFileOutput } from "../../src/contracts/filesystem-output.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

for (const flag of ["w", "a"] as const) {
  for (const byteCount of [8, 16]) for (const chunkSize of [1, byteCount]) test(`native writes settle before producer reuse: ${flag}, bytes=${byteCount}, chunk=${chunkSize}`, async () => {
    const backing = createMemoryFuseFileSystem();
    const fs = backing;
    let released = false;
    const release = fs.release.bind(fs);
    fs.release = async (...args) => { await release(...args); released = true; };
    const target = await openFileOutput({ fs, signal: new AbortController().signal }, "/out", { flag });
    const borrowed = new Uint8Array(chunkSize).fill(65);
    for (let offset = 0; offset < byteCount; offset += chunkSize) await target.sink.write(borrowed);
    borrowed.fill(0);
    assert.equal(released, false);
    assert.deepEqual(await readFuseFile(backing, "/out"), new Uint8Array(byteCount).fill(65));
    await target.finish();
    assert.equal(released, true);
  });

  test(`slice boundaries retain acknowledgment backpressure: ${flag}`, async () => {
    const backing = createMemoryFuseFileSystem();
    const fs = backing;
    const entered = deferred(), release = deferred();
    const lengths: number[] = [];
    const consume = async (bytes: Uint8Array): Promise<number> => {
      lengths.push(bytes.length);
      if (lengths.length === 1) { entered.resolve(); await release.promise; }
      assert.equal(bytes[0], 65);
      assert.equal(bytes.at(-1), 65);
      return bytes.length;
    };
    fs.write = async (_ino, _fh, _offset, bytes) => consume(bytes);
    fs.append = async (_ino, _fh, bytes) => ({ count: await consume(bytes) });
    const target = await openFileOutput({ fs, signal: new AbortController().signal }, "/out", { flag });
    const borrowed = new Uint8Array(4 * 1024 * 1024 + 1).fill(65);
    let written = false;
    const writing = target.sink.write(borrowed).then(() => { written = true; });
    await entered.promise;
    assert.equal(written, false);
    assert.deepEqual(lengths, [4 * 1024 * 1024]);
    release.resolve();
    await writing;
    borrowed.fill(0);
    assert.deepEqual(lengths, [4 * 1024 * 1024, 1]);
    await target.finish();
  });

  for (const reason of [undefined, null, false, 0, "", new FsError("EIO")]) test(`parent cancellation joins held native cleanup: ${flag}, reason=${String(reason)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const entered = deferred(), canceled = deferred(), release = deferred();
    let cleanup!: InvocationCleanup;
    let joined = false;
    const consume = async (signal: AbortSignal): Promise<number> => {
      try {
        const interrupted = new Promise<void>(resolve => signal.addEventListener("abort", () => { canceled.resolve(); resolve(); }, { once: true }));
        entered.resolve();
        await interrupted;
        signal.throwIfAborted();
        return 0;
      } finally { await release.promise; joined = true; }
    };
    fs.write = async (_ino, _fh, _offset, _bytes, options) => consume(options!.signal!);
    fs.append = async (_ino, _fh, _bytes, options) => ({ count: await consume(options!.signal!) });
    const target = await openFileOutput({ fs, signal: controller.signal, registerCleanup: callback => { cleanup = callback; } }, "/out", { flag });
    const writing = assert.rejects(target.sink.write(Uint8Array.of(65)), error => error === controller.signal.reason);
    await entered.promise;
    controller.abort(reason);
    await canceled.promise;
    let closed = false;
    const closing = Promise.all([cleanup(), target.abort(controller.signal.reason)]).then(() => { closed = true; });
    await Promise.resolve();
    assert.equal(closed, false);
    assert.equal(joined, false);
    release.resolve();
    await Promise.all([writing, closing]);
    assert.equal(joined, true);
    await assert.rejects(target.finish(), error => error === controller.signal.reason);
  });

  test(`finish joins queued and empty writes: ${flag}`, async () => {
    const backing = createMemoryFuseFileSystem();
    const target = await openFileOutput({ fs: backing, signal: new AbortController().signal }, "/out", { flag });
    const first = target.sink.write(Uint8Array.of(1));
    const empty = target.sink.write(new Uint8Array());
    const second = target.sink.write(Uint8Array.of(2));
    await Promise.all([first, empty, second, target.finish()]);
    assert.deepEqual(await readFuseFile(backing, "/out"), Uint8Array.of(1, 2));
    await assert.rejects(target.sink.write(Uint8Array.of(3)), { code: "EBADF" });
  });
}
