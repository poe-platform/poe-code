import { readFuseFileStream, removeFusePath } from "../../../../src/runtime-core.js";
import { readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "../../../../src/runtime-core.js";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { collectBytes, FsError, readBytes, toByteSource } from "../../../../src/contracts/index.js";
import type { ByteSource } from "../../../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../../../../src/fs/overlay/index.js";
import { openRealFuseFileSystem } from "../../../../src/fs/real/index.js";
import { decode, deferred, encode, fixture, immutable, snapshot, wrapped } from "./helpers.js";

for (const flag of ["w", "a", "wx", "ax"] as const) {
  test(`overlay streamed ${flag} uses retained inode reads and preserves lower bytes`, async (context) => {
    const { overlay, upper, lower, backing } = await fixture(context, async (lower) => {
      if (!flag.endsWith("x")) await writeFuseFile(lower, "/file", encode("base"));
    });
    context.after(async () => { await overlay.destroy(); await lower.destroy(); await upper.destroy(); await backing.destroy(); });
    const read = lower.read.bind(lower);
    let copyReads = 0;
    lower.read = async (ino, fh, offset, size, options) => {
      copyReads++;
      assert.ok(size > 0 && size <= 65536);
      return read(ino, fh, offset, size, options);
    };
    const bytes = new Uint8Array([0, 128, 255]);
    await writeFuseFile(overlay, "/file", toByteSource(bytes), { flag });
    const expected = flag === "a" ? new Uint8Array([...encode("base"), ...bytes]) : bytes;
    const chunks: Uint8Array[] = [];
    for await (const chunk of readFuseFileStream(overlay, "/file", { chunkSize: 1, maxBytes: 16 })) {
      assert.equal(chunk.length, 1);
      chunks.push(chunk);
    }
    assert.deepEqual(new Uint8Array(chunks.flatMap(chunk => [...chunk])), expected);
    assert.deepEqual(await readFuseFile(upper, "/file", { maxBytes: 16 }), expected);
    if (flag === "a") assert.ok(copyReads > 0);
    if (flag.endsWith("x")) assert.equal(copyReads, 0);
    assert.deepEqual((await readFuseDirectory(upper, "/")).map(entry => decode(entry.name)), ["file"]);
  });
}

test("overlay with real upper streams exact empty/binary data and large ranged reads", async (context) => {
  const output = fileURLToPath(new URL("../../../../../out/", import.meta.url));
  await mkdir(output, { recursive: true });
  const root = await mkdtemp(`${output}real-stream-`);
  const real = await openRealFuseFileSystem(root);
  const backing = createMemoryFuseFileSystem();
  const { lower, mutations } = immutable(backing);
  const before = await snapshot(backing);
  const large = Uint8Array.from({ length: 4099 }, (unused, index) => index % 256);
  await writeFuseFile(real, "/large", large);
  let reads = 0;
  const upper = wrapped(real, {
    async read(ino, fh, offset, size, options) {
      reads++;
      assert.ok(size > 0 && size <= 19);
      return real.read(ino, fh, offset, size, options);
    },
  });
  const overlay = createOverlayFuseFileSystem({ upper, lower, maxBufferBytes: 128 });
  context.after(async () => {
    await overlay.destroy(); await upper.destroy(); await real.destroy();
    assert.deepEqual(mutations, []);
    assert.deepEqual(await snapshot(backing), before);
    await lower.destroy(); await backing.destroy();
    await rm(root, { recursive: true, force: true });
  });
  assert.deepEqual(await collectBytes(readFuseFileStream(overlay, "/large", { start: 1023, endExclusive: 2057, chunkSize: 19 }), { maxBytes: 1034 }), large.slice(1023, 2057));
  assert.ok(reads > 1);
  await writeFuseFile(overlay, "/empty", toByteSource(new Uint8Array()));
  await writeFuseFile(overlay, "/binary", toByteSource(large.slice(0, 128)));
  assert.deepEqual(await readFuseFile(real, "/empty", { maxBytes: 0 }), new Uint8Array());
  assert.deepEqual(await readFuseFile(real, "/binary", { maxBytes: 128 }), large.slice(0, 128));
  assert.deepEqual((await readFuseDirectory(real, "/")).map(entry => decode(entry.name)).sort(), ["binary", "empty", "large"]);
});

test("overlay publication admits maxBufferBytes before replacing existing data", async (context) => {
  const { overlay, upper, lower, backing } = await fixture(context, undefined, 128);
  context.after(async () => { await overlay.destroy(); await lower.destroy(); await upper.destroy(); await backing.destroy(); });
  const bytes = Uint8Array.from({ length: 128 }, (unused, index) => index);
  const created = await overlay.publish!(overlay.root, encode("binary"), toByteSource(bytes), { expected: null });
  await overlay.forget(created.ino, 1);
  const expected = (await statFusePath(overlay, "/binary")).revision!;
  let pulls = 0, returns = 0;
  const source: ByteSource = { [Symbol.asyncIterator]() { return {
    async next() { pulls++; assert.ok(pulls <= 2); return { done: false, value: bytes }; },
    async return() { returns++; return { done: true, value: undefined }; },
  }; } };
  await assert.rejects(overlay.publish!(overlay.root, encode("binary"), source, { expected, maxBytes: 4099 }), { code: "EFBIG" });
  assert.equal(pulls, 2);
  assert.equal(returns, 1);
  assert.deepEqual(await readFuseFile(upper, "/binary", { maxBytes: 128 }), bytes);
  assert.deepEqual((await readFuseDirectory(upper, "/")).map(entry => decode(entry.name)), ["binary"]);
});

test("streamed input awaits upper consumption instead of reading ahead", { timeout: 2000 }, async (context) => {
  const { overlay, upper, lower, backing } = await fixture(context);
  context.after(async () => { await overlay.destroy(); await lower.destroy(); await upper.destroy(); await backing.destroy(); });
  const blocked = deferred<void>(), released = deferred<void>();
  let pulls = 0;
  const publish = upper.publish!.bind(upper);
  upper.publish = async (parent, name, source, options) => {
    const iterator = source[Symbol.asyncIterator]();
    const first = await iterator.next();
    assert.equal(first.done, false);
    blocked.resolve();
    await released.promise;
    return publish(parent, name, (async function* () {
      yield first.value;
      while (true) {
        const next = await iterator.next();
        if (next.done) return;
        yield next.value;
      }
    })(), options);
  };
  const writing = overlay.publish!(overlay.root, encode("file"), (async function* () {
    for (const value of [0, 128, 255]) { pulls++; yield new Uint8Array([value]); }
  })(), { expected: null, maxBytes: 3 });
  try {
    await blocked.promise;
    assert.equal(pulls, 1);
    assert.deepEqual(await readFuseDirectory(overlay, "/"), []);
    assert.deepEqual(await readFuseDirectory(upper, "/"), []);
    assert.equal(pulls, 1);
  } finally { released.resolve(); }
  const published = await writing;
  await overlay.forget(published.ino, 1);
  assert.equal(pulls, 3);
  assert.deepEqual(await readFuseFile(upper, "/file", { maxBytes: 3 }), new Uint8Array([0, 128, 255]));
  assert.deepEqual((await readFuseDirectory(upper, "/")).map(entry => decode(entry.name)), ["file"]);
});

test("failed streamed publication preserves lower, whiteouts, and existing upper contents", async (context) => {
  const { overlay, upper, lower, backing } = await fixture(context, async (lower, upper) => {
    await writeFuseFile(lower, "/file", encode("lower"));
    await writeFuseFile(lower, "/removed", encode("hidden"));
    await writeFuseFile(upper, "/file", encode("upper"));
  });
  context.after(async () => { await overlay.destroy(); await lower.destroy(); await upper.destroy(); await backing.destroy(); });
  const failure = new FsError("ENOSPC");
  const publish = upper.publish!.bind(upper);
  upper.publish = (parent, name, source, options) => publish(parent, name, (async function* () {
    yield* source;
    throw failure;
  })(), options);
  await removeFusePath(overlay, "/removed");
  const expected = (await statFusePath(overlay, "/file")).revision!;
  await assert.rejects(overlay.publish!(overlay.root, encode("file"), toByteSource("replacement"), { expected, maxBytes: 11 }), error => error === failure);
  assert.deepEqual(await readFuseFile(upper, "/file", { maxBytes: 5 }), encode("upper"));
  await assert.rejects(statFusePath(overlay, "/removed"), { code: "ENOENT" });
  assert.deepEqual((await readFuseDirectory(upper, "/")).map(entry => decode(entry.name)), ["file"]);
});

test("retained lower handles support streams without pathname read fallbacks", async (context) => {
  const { overlay, upper, lower, backing } = await fixture(context, lower => writeFuseFile(lower, "/file", encode("base")), 8);
  context.after(async () => { await overlay.destroy(); await lower.destroy(); await upper.destroy(); await backing.destroy(); });
  let retainedOpens = 0, releases = 0, reads = 0;
  const open = lower.open.bind(lower), release = lower.release.bind(lower), read = lower.read.bind(lower);
  lower.open = async (ino, options) => { retainedOpens++; return open(ino, options); };
  const openSnapshot = lower.openSnapshot!.bind(lower);
  lower.openSnapshot = async (ino, options) => { retainedOpens++; return openSnapshot(ino, options); };
  lower.read = async (ino, fh, offset, size, options) => {
    reads++;
    assert.ok(size > 0 && size <= 65536);
    return read(ino, fh, offset, size, options);
  };
  lower.release = async (ino, fh, options) => { releases++; await release(ino, fh, options); };
  assert.deepEqual(await collectBytes(readFuseFileStream(overlay, "/file"), { maxBytes: 8 }), encode("base"));
  await writeFuseFile(overlay, "/file", toByteSource("!"), { flag: "a" });
  assert.deepEqual(await collectBytes(readFuseFileStream(overlay, "/file"), { maxBytes: 8 }), encode("base!"));
  assert.equal(retainedOpens, 2);
  assert.equal(releases, 2);
  assert.ok(reads >= 2);
  assert.deepEqual(await readFuseFile(backing, "/file", { maxBytes: 4 }), encode("base"));
});

test("a non-atomic upper never consumes a mutation stream or gains atomic capability", async (context) => {
  const { overlay, upper, lower, backing } = await fixture(context);
  context.after(async () => { await overlay.destroy(); await lower.destroy(); await upper.destroy(); await backing.destroy(); });
  delete upper.publish;
  const getattr = upper.getattr.bind(upper);
  upper.getattr = async (...args) => ({ ...await getattr(...args), atomicPublication: false });
  let acquired = false;
  const source: ByteSource = { [Symbol.asyncIterator]() { acquired = true; throw new Error("consumed"); } };
  assert.equal((await overlay.getattr(overlay.root)).atomicPublication, false);
  await assert.rejects(overlay.publish!(overlay.root, encode("file"), source, { expected: null, maxBytes: 1 }), { code: "ENOTSUP" });
  assert.equal(acquired, false);
  assert.deepEqual(await readFuseDirectory(upper, "/"), []);
});

test("overlay streamed read cancels its delegate and drains the retained handle before rejection", { timeout: 2000 }, async (context) => {
  const { overlay, upper, lower, backing } = await fixture(context, lower => writeFuseFile(lower, "/file", encode("data")));
  context.after(async () => { await overlay.destroy(); await lower.destroy(); await upper.destroy(); await backing.destroy(); });
  const started = deferred<void>();
  let rejectPending!: (reason: unknown) => void;
  const pending = new Promise<Uint8Array>((resolve, reject) => { rejectPending = reject; });
  let closed = 0, settled = false;
  let operationSignal: AbortSignal | undefined;
  const release = lower.release.bind(lower);
  lower.read = (_ino, _fh, _offset, _size, options) => { operationSignal = options?.signal; started.resolve(); return pending; };
  lower.release = async (ino, fh, options) => { closed++; await release(ino, fh, options); };
  const controller = new AbortController();
  const reading = readFuseFileStream(overlay, "/file", { signal: controller.signal })[Symbol.asyncIterator]().next();
  void reading.then(() => { settled = true; }, () => { settled = true; });
  await started.promise;
  const reason = new Error("stop overlay reader");
  try {
    controller.abort(reason);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(operationSignal?.aborted, true);
    assert.equal(operationSignal?.reason, reason);
    assert.equal(settled, false, "stream completion drains the pending descriptor operation");
    assert.equal(closed, 0, "the pending read still owns its descriptor");
  } finally {
    rejectPending(new Error("late lower failure"));
    await reading.catch(() => {});
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  await assert.rejects(reading, error => error === reason);
  assert.equal(settled, true);
  assert.equal(closed, 1);
});

test("overlay read errors retain identity and close the retained handle", async (context) => {
  const { overlay, upper, lower, backing } = await fixture(context, lower => writeFuseFile(lower, "/file", encode("data")));
  context.after(async () => { await overlay.destroy(); await lower.destroy(); await upper.destroy(); await backing.destroy(); });
  const failure = new FsError("EIO", { path: "/provider/file" });
  let closed = 0;
  const release = lower.release.bind(lower);
  lower.read = async () => { throw failure; };
  lower.release = async (ino, fh, options) => { closed++; await release(ino, fh, options); throw new Error("cleanup failure"); };
  await assert.rejects(collectBytes(readFuseFileStream(overlay, "/file"), { maxBytes: 4 }), error => error === failure);
  assert.equal(closed, 1);
});

test("overlay writer failure wins over failing input cleanup and never publishes", async (context) => {
  const { overlay, upper, lower, backing } = await fixture(context, lower => writeFuseFile(lower, "/file", encode("original")));
  context.after(async () => { await overlay.destroy(); await lower.destroy(); await upper.destroy(); await backing.destroy(); });
  const failure = new FsError("ENOSPC");
  let returned = 0;
  const source: ByteSource = { [Symbol.asyncIterator]() { return {
    async next() { return { done: false as const, value: encode("partial") }; },
    async return() { returned++; throw new Error("input cleanup failure"); },
  }; } };
  upper.publish = async (parent, name, input, options) => {
    for await (const chunk of readBytes(input, options.signal)) {
      assert.deepEqual(chunk, encode("partial"));
      throw failure;
    }
    assert.fail("writer must receive one chunk");
  };
  const expected = (await statFusePath(overlay, "/file")).revision!;
  await assert.rejects(overlay.publish!(overlay.root, encode("file"), source, { expected, maxBytes: 7 }), error => error === failure);
  assert.equal(returned, 1);
  assert.deepEqual(await readFuseFile(backing, "/file", { maxBytes: 8 }), encode("original"));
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
    test(`overlay publication cleanup characterization: primary=${primary}, ${label}`, { timeout: 2000 }, async (context) => {
      const { overlay, upper, lower, backing } = await fixture(context, lower => writeFuseFile(lower, "/file", encode("original")));
      context.after(async () => { await overlay.destroy(); await lower.destroy(); await upper.destroy(); await backing.destroy(); });
      const entered = deferred<void>(), release = deferred<void>();
      const secondary = primary ? publicationReasons[(index + 1) % publicationReasons.length]!.reason : reason;
      let returns = 0, settled = false;
      const source: ByteSource = { [Symbol.asyncIterator]() { return {
        async next() { return { done: false, value: encode("partial") }; },
        async return() { returns++; entered.resolve(); await release.promise; throw secondary; },
      }; } };
      const publish = upper.publish!.bind(upper);
      upper.publish = async (parent, name, input, options) => {
        let bytes: Uint8Array | undefined;
        for await (const chunk of readBytes(input, options.signal)) {
          bytes = new Uint8Array(chunk);
          if (primary) throw reason;
          break;
        }
        assert.ok(bytes);
        return publish(parent, name, toByteSource(bytes), options);
      };
      const expected = (await statFusePath(overlay, "/file")).revision!;
      const operation = overlay.publish!(overlay.root, encode("file"), source, { expected, maxBytes: 7 });
      void operation.then(() => { settled = true; }, () => { settled = true; });
      try {
        await Promise.race([entered.promise, operation.catch(() => {})]);
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.equal(settled, false);
        assert.equal(returns, 1);
        assert.deepEqual(await readFuseFile(backing, "/file", { maxBytes: 8 }), encode("original"));
        await assert.rejects(statFusePath(upper, "/file"), { code: "ENOENT" });
        release.resolve();
        await assert.rejects(operation, error => Object.is(error, reason));
        assert.equal(returns, 1);
        assert.deepEqual(await readFuseFile(overlay, "/file", { maxBytes: 8 }), encode("original"));
        assert.deepEqual(await readFuseFile(backing, "/file", { maxBytes: 8 }), encode("original"));
        assert.deepEqual(await readFuseDirectory(upper, "/"), []);
      } finally { release.resolve(); await operation.catch(() => {}); }
    });
  }
}

for (const primary of [false, true]) {
  test(`overlay publication cleanup characterization: late abort, primary=${primary}`, { timeout: 2000 }, async (context) => {
    const { overlay, upper, lower, backing } = await fixture(context, lower => writeFuseFile(lower, "/file", encode("original")));
    context.after(async () => { await overlay.destroy(); await lower.destroy(); await upper.destroy(); await backing.destroy(); });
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
    const publish = upper.publish!.bind(upper);
    upper.publish = async (parent, name, input, options) => {
      let bytes: Uint8Array | undefined;
      for await (const chunk of readBytes(input, options.signal)) {
        bytes = new Uint8Array(chunk);
        if (primary) throw 0;
        break;
      }
      assert.ok(bytes);
      return publish(parent, name, toByteSource(bytes), options);
    };
    const expected = (await statFusePath(overlay, "/file")).revision!;
    const operation = overlay.publish!(overlay.root, encode("file"), source, { expected, maxBytes: 7, signal: controller.signal });
    void operation.catch(() => {});
    try {
      await Promise.race([entered.promise, operation.catch(() => {})]);
      assert.equal(returns, 1);
      controller.abort(false);
      await assert.rejects(operation, error => Object.is(error, primary ? 0 : controller.signal.reason));
      assert.equal(cleaned, false);
      assert.equal(returns, 1);
    } finally { release.resolve(); await operation.catch(() => {}); await cleanup?.catch(() => {}); }
    assert.equal(cleaned, true);
    assert.deepEqual(await readFuseFile(overlay, "/file", { maxBytes: 8 }), encode("original"));
    assert.deepEqual(await readFuseDirectory(upper, "/"), []);
  });
}
