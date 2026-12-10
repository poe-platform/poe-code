import { readFuseFileStream, removeFusePath } from "@poe-code/safe-fs/runtime-core";
import { readFuseDirectory, readFuseFile, renameFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { collectBytes, FsError, toByteSource } from "../../../src/contracts/index.js";
import type { ByteSource } from "../../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../../../src/fs/overlay/index.js";
import { createRealFuseFileSystem } from "../../../src/fs/real/index.js";
import { deferred, encode, immutable, snapshot, wrapped } from "./helpers.js";

for (const flag of ["w", "a", "wx", "ax"] as const) {
  test(`overlay streamed ${flag} does not collect through either backend readFile`, async () => {
    const upper = createMemoryFuseFileSystem();
    const lower = createMemoryFuseFileSystem();
    const exclusive = flag.endsWith("x");
    if (!exclusive) await writeFuseFile(lower, "/file", encode("base"));
    const before = await snapshot(lower);
    const readonly = immutable(lower);
    const overlay = createOverlayFuseFileSystem({
      upper: wrapped(upper, { async readFile() { assert.fail("upper readFile used by streaming write"); } }),
      lower: wrapped(readonly.lower, { async readFile() { assert.fail("lower readFile used by streaming copy-up"); } }),
    });
    const bytes = new Uint8Array([0, 128, 255]);
    await writeFuseFile(overlay, "/file", toByteSource(bytes), { flag });
    const expected = flag === "a" ? new Uint8Array([...encode("base"), ...bytes]) : bytes;
    assert.deepEqual(await collectBytes(readFuseFileStream(overlay, "/file", { chunkSize: 1 }), { maxBytes: 16 }), expected);
    assert.deepEqual(await readFuseFile(upper, "/file"), expected);
    assert.equal(overlay.capabilities.streamingRead, true);
    assert.equal(overlay.capabilities.streamingWrite, true);
    assert.equal(overlay.capabilities.atomicRename, false);
    assert.deepEqual(readonly.mutations, []);
    assert.deepEqual(await snapshot(lower), before);
    assert.deepEqual((await readFuseDirectory(upper, "/")).map((entry) => entry.name), ["file"]);
  });
}

test("overlay with real upper streams exact empty/binary data and large ranged reads", async (context) => {
  const root = await mkdtemp(fileURLToPath(new URL(".real-stream-", import.meta.url)));
  context.after(() => rm(root, { recursive: true, force: true }));
  const real = createRealFuseFileSystem({ root });
  const lower = createMemoryFuseFileSystem();
  const large = Uint8Array.from({ length: 4099 }, (unused, index) => index % 256);
  await real.writeFile("/large", large);
  const overlay = createOverlayFuseFileSystem({
    upper: wrapped(real, { async readFile() { assert.fail("streamed read must not use readFile"); } }),
    lower,
    maxBufferBytes: 128,
  });
  assert.deepEqual(await collectBytes(readFuseFileStream(overlay, "/large", { start: 1023, endExclusive: 2057, chunkSize: 19 }), { maxBytes: 1034 }), large.slice(1023, 2057));
  await writeFuseFile(overlay, "/empty", toByteSource(new Uint8Array()));
  await writeFuseFile(overlay, "/binary", toByteSource(large.slice(0, 128)));
  assert.deepEqual(await real.readFile("/empty"), new Uint8Array());
  assert.deepEqual(await real.readFile("/binary"), large.slice(0, 128));
  await assert.rejects(writeFuseFile(overlay, "/binary", toByteSource(large)), { code: "EFBIG" });
  assert.deepEqual(await real.readFile("/binary"), large.slice(0, 128));
  assert.deepEqual((await real.readdir("/")).map((entry) => entry.name).sort(), ["binary", "empty", "large"]);
});

test("streamed input awaits upper consumption instead of reading ahead", { timeout: 2000 }, async () => {
  const upper = createMemoryFuseFileSystem();
  const blocked = deferred<void>();
  const released = deferred<void>();
  let pulls = 0;
  let firstWrite = true;
  const overlay = createOverlayFuseFileSystem({ upper: wrapped(upper, {
    async writeStream(path, source, options) {
      if (!firstWrite) return writeFuseFile(upper, path, source, options);
      firstWrite = false;
      const iterator = source[Symbol.asyncIterator]();
      const first = await iterator.next();
      assert.equal(first.done, false);
      blocked.resolve();
      await released.promise;
      await writeFuseFile(upper, path, (async function* () {
        yield first.value;
        while (true) {
          const next = await iterator.next();
          if (next.done) return;
          yield next.value;
        }
      })(), options);
    },
  }), lower: createMemoryFuseFileSystem() });
  const writing = writeFuseFile(overlay, "/file", (async function* () {
    for (const value of [0, 128, 255]) { pulls++; yield new Uint8Array([value]); }
  })());
  await blocked.promise;
  assert.equal(pulls, 1);
  assert.deepEqual(await readFuseDirectory(overlay, "/"), []);
  await overlay.cleanup();
  assert.equal(pulls, 1);
  released.resolve();
  await writing;
  assert.deepEqual(await readFuseFile(upper, "/file"), new Uint8Array([0, 128, 255]));
  assert.deepEqual((await readFuseDirectory(upper, "/")).map((entry) => entry.name), ["file"]);
});

test("failed streamed publication preserves lower, whiteouts, and existing upper contents", async () => {
  const upper = createMemoryFuseFileSystem();
  const lower = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", encode("lower"));
  await writeFuseFile(lower, "/removed", encode("hidden"));
  await writeFuseFile(upper, "/file", encode("upper"));
  const before = await snapshot(lower);
  const failure = new FsError("ENOSPC");
  const overlay = createOverlayFuseFileSystem({ upper: wrapped(upper, {
    async rename(source, destination, options) {
      if (destination === "/file") throw failure;
      await renameFusePath(upper, source, destination, options);
    },
  }), lower: immutable(lower).lower });
  await removeFusePath(overlay, "/removed");
  await assert.rejects(writeFuseFile(overlay, "/file", toByteSource("replacement")), (error: unknown) => error === failure);
  assert.deepEqual(await readFuseFile(upper, "/file"), encode("upper"));
  assert.deepEqual(await snapshot(lower), before);
  await assert.rejects(statFusePath(overlay, "/removed"), { code: "ENOENT" });
  assert.deepEqual((await readFuseDirectory(upper, "/")).map((entry) => entry.name), ["file"]);
});

test("retained lower handles support streams without pathname read fallbacks", async () => {
  const upper = createMemoryFuseFileSystem();
  const lower = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", encode("base"));
  let retainedOpens = 0;
  const overlay = createOverlayFuseFileSystem({ upper, lower: wrapped(lower, {
    capabilities: { ...lower.capabilities, streamingRead: false },
    readStream() { assert.fail("explicitly unsupported lower stream invoked"); },
    async readFile() { assert.fail("pathname fallback must not replace a retained read"); },
    async openReadFile(path, options) { retainedOpens++; return lower.openReadFile(path, options); },
  }), maxBufferBytes: 8 });
  assert.equal(overlay.capabilities.streamingRead, true);
  assert.equal(overlay.capabilities.streamingWrite, true);
  assert.deepEqual(await collectBytes(readFuseFileStream(overlay, "/file"), { maxBytes: 8 }), encode("base"));
  await writeFuseFile(overlay, "/file", toByteSource("!"), { flag: "a" });
  assert.deepEqual(await collectBytes(readFuseFileStream(overlay, "/file"), { maxBytes: 8 }), encode("base!"));
  assert.equal(retainedOpens, 2);
  assert.deepEqual(await readFuseFile(lower, "/file"), encode("base"));
});

test("a non-atomic upper never consumes a mutation stream or gains atomic capability", async () => {
  const upper = createMemoryFuseFileSystem();
  const overlay = createOverlayFuseFileSystem({ upper: wrapped(upper, {
    capabilities: { ...upper.capabilities, atomicRename: false },
  }), lower: createMemoryFuseFileSystem() });
  let acquired = false;
  const source: ByteSource = { [Symbol.asyncIterator]() { acquired = true; throw new Error("consumed"); } };
  assert.equal(overlay.capabilities.atomicRename, false);
  assert.equal(overlay.capabilities.streamingWrite, false);
  await assert.rejects(writeFuseFile(overlay, "/file", source), { code: "ENOTSUP" });
  assert.equal(acquired, false);
  assert.deepEqual(await readFuseDirectory(upper, "/"), []);
});

test("overlay streamed read aborts blocked delegate and observes late failure", { timeout: 2000 }, async () => {
  const lower = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", encode("data"));
  const started = deferred<void>();
  let rejectPending!: (reason: unknown) => void;
  const pending = new Promise<Uint8Array>((resolve, reject) => { rejectPending = reject; });
  let closed = 0;
  const overlay = createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower: wrapped(lower, {
    async openReadFile(path, options) {
      const handle = await lower.openReadFile(path, options);
      return {
        stat: handle.stat.bind(handle),
        read() { started.resolve(); return pending; },
        async close() { closed++; await handle.close(); },
      };
    },
  }) });
  const controller = new AbortController();
  const reading = readFuseFileStream(overlay, "/file", { signal: controller.signal })[Symbol.asyncIterator]().next();
  await started.promise;
  const reason = new Error("stop overlay reader");
  controller.abort(reason);
  await assert.rejects(reading, (error: unknown) => error === reason);
  await Promise.resolve();
  assert.equal(closed, 1);
  rejectPending(new Error("late lower failure"));
  await new Promise<void>((resolve) => setImmediate(resolve));
});

test("overlay read errors retain identity and close the retained handle", async () => {
  const lower = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", encode("data"));
  const failure = new FsError("EIO", { path: "/provider/file" });
  let closed = 0;
  const overlay = createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower: wrapped(lower, {
    async openReadFile(path, options) {
      const handle = await lower.openReadFile(path, options);
      return {
        stat: handle.stat.bind(handle),
        async read() { throw failure; },
        async close() { closed++; await handle.close(); throw new Error("cleanup failure"); },
      };
    },
  }) });
  await assert.rejects(collectBytes(readFuseFileStream(overlay, "/file"), { maxBytes: 4 }), (error: unknown) => error === failure);
  assert.equal(closed, 1);
});

test("overlay writer failure wins over failing input cleanup and never publishes", async () => {
  const upper = createMemoryFuseFileSystem();
  const lower = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", encode("original"));
  const failure = new FsError("ENOSPC");
  let returned = 0;
  const source: ByteSource = { [Symbol.asyncIterator]() { return {
    async next() { return { done: false as const, value: encode("partial") }; },
    async return() { returned++; throw new Error("input cleanup failure"); },
  }; } };
  const overlay = createOverlayFuseFileSystem({ upper: wrapped(upper, {
    async writeStream(path, input) {
      const first = await input[Symbol.asyncIterator]().next();
      assert.equal(first.done, false);
      await writeFuseFile(upper, path, first.value);
      throw failure;
    },
  }), lower });
  await assert.rejects(writeFuseFile(overlay, "/file", source), (error: unknown) => error === failure);
  assert.equal(returned, 1);
  assert.deepEqual(await readFuseFile(lower, "/file"), encode("original"));
  assert.deepEqual(await readFuseDirectory(upper, "/"), []);
});

const publicationReasons: readonly { label: string; reason: unknown }[] = [
  { label: "undefined", reason: undefined }, { label: "null", reason: null },
  { label: "false", reason: false }, { label: "zero", reason: 0 },
  { label: "empty", reason: "" }, { label: "NaN", reason: NaN },
  { label: "FsError", reason: new FsError("ENOSPC") }, { label: "object", reason: { publication: true } },
];

for (const primary of [false, true]) {
  for (const [index, { label, reason }] of publicationReasons.entries()) {
    test(`overlay publication cleanup characterization: primary=${primary}, ${label}`, { timeout: 2000 }, async () => {
      const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
      await writeFuseFile(lower, "/file", encode("original"));
      const entered = deferred<void>(), release = deferred<void>();
      const secondary = primary ? publicationReasons[(index + 1) % publicationReasons.length]!.reason : reason;
      let returns = 0, settled = false;
      const source: ByteSource = { [Symbol.asyncIterator]() { return {
        async next() { return { done: false, value: encode("partial") }; },
        async return() { returns++; entered.resolve(); await release.promise; throw secondary; },
      }; } };
      const overlay = createOverlayFuseFileSystem({ upper: wrapped(upper, {
        async writeStream(path, input) {
          const first = await input[Symbol.asyncIterator]().next();
          assert.equal(first.done, false);
          await writeFuseFile(upper, path, first.value);
          if (primary) throw reason;
        },
      }), lower });
      const operation = writeFuseFile(overlay, "/file", source);
      void operation.then(() => { settled = true; }, () => { settled = true; });
      try {
        await entered.promise;
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.equal(settled, false);
        assert.equal(returns, 1);
        assert.deepEqual(await readFuseFile(lower, "/file"), encode("original"));
        await assert.rejects(statFusePath(upper, "/file"), { code: "ENOENT" });
        release.resolve();
        await assert.rejects(operation, error => Object.is(error, reason));
        assert.equal(returns, 1);
        assert.deepEqual(await readFuseFile(overlay, "/file"), encode("original"));
        assert.deepEqual(await readFuseFile(lower, "/file"), encode("original"));
        assert.deepEqual(await readFuseDirectory(upper, "/"), []);
      } finally { release.resolve(); await operation.catch(() => {}); }
    });
  }
}

for (const primary of [false, true]) {
  test(`overlay publication cleanup characterization: late abort, primary=${primary}`, { timeout: 2000 }, async () => {
    const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", encode("original"));
    const entered = deferred<void>(), release = deferred<void>();
    const controller = new AbortController();
    let returns = 0, cleaned = false;
    let cleanup: Promise<IteratorResult<Uint8Array>> | undefined;
    const source: ByteSource = { [Symbol.asyncIterator]() { return {
      async next() { return { done: false, value: encode("partial") }; },
      return() {
        returns++;
        cleanup = (async () => { entered.resolve(); await release.promise; cleaned = true; throw new Error("late input cleanup"); })();
        return cleanup;
      },
    }; } };
    const overlay = createOverlayFuseFileSystem({ upper: wrapped(upper, {
      async writeStream(path, input) {
        const first = await input[Symbol.asyncIterator]().next();
        await writeFuseFile(upper, path, first.value);
        if (primary) throw 0;
      },
    }), lower });
    const operation = writeFuseFile(overlay, "/file", source, { signal: controller.signal });
    void operation.catch(() => {});
    try {
      await entered.promise;
      controller.abort(false);
      await assert.rejects(operation, error => Object.is(error, primary ? 0 : controller.signal.reason));
      assert.equal(cleaned, false);
      assert.equal(returns, 1);
    } finally { release.resolve(); await operation.catch(() => {}); await cleanup?.catch(() => {}); }
    assert.equal(cleaned, true);
    assert.deepEqual(await readFuseFile(overlay, "/file"), encode("original"));
    assert.deepEqual(await readFuseDirectory(upper, "/"), []);
  });
}
