import assert from "node:assert/strict";
import { onTestFinished, test, vi } from "vitest";
import {
  compareFuseInodes, createMemoryFuseFileSystem, createReadOnlyFuseFileSystem, createS3FuseFileSystem,
  mkdirFusePath, MockS3Client, openFuseFile, readFuseFileStream, removeFusePath, resolveFusePath,
  scopeFuseFileSystem, setattrFusePath, statFusePath, toByteSource, writeFuseFile, type FuseFileSystem,
} from "../src/core.js";

function own(fs: FuseFileSystem) {
  onTestFinished(() => fs.destroy());
  return fs;
}

test("scoped creation masks apply to new memory entries and preserve inode authority", async () => {
  const memory = own(createMemoryFuseFileSystem());
  const signal = new AbortController().signal;
  const scoped = own(scopeFuseFileSystem(memory, () => {}, signal, { creationMask: 0o077 }));
  await writeFuseFile(scoped, "/write", new Uint8Array());
  await writeFuseFile(scoped, "/append", new Uint8Array(), { flag: "a" });
  await writeFuseFile(scoped, "/stream", toByteSource("data"));
  const opened = await openFuseFile(scoped, "/open", { flag: "wx" });
  await opened.release();
  const nested = own(scopeFuseFileSystem(scoped, () => {}, signal));
  await writeFuseFile(nested, "/nested", new Uint8Array());
  for (const path of ["/write", "/append", "/stream", "/open", "/nested"]) {
    const original = await resolveFusePath(memory, path), view = await resolveFusePath(nested, path);
    try {
      assert.equal(original.attr.mode! & 0o777, 0o600);
      assert.equal(await compareFuseInodes(memory, original.ino, nested, view.ino, {}), true);
    } finally { await view.forget(); await original.forget(); }
  }
  await setattrFusePath(memory, "/write", { mode: 0o640 });
  await writeFuseFile(scoped, "/write", new Uint8Array());
  assert.equal((await statFusePath(memory, "/write")).mode! & 0o777, 0o640);
  await writeFuseFile(memory, "/unscoped", new Uint8Array());
  assert.equal((await statFusePath(memory, "/unscoped")).mode! & 0o777, 0o666);
});

test("S3 keeps its advisory default and explicit object modes through a scope", async () => {
  const remote = own(createS3FuseFileSystem({ transport: new MockS3Client({ buckets: ["bucket"] }), bucket: "bucket" }));
  await writeFuseFile(remote, "/existing", new Uint8Array(), { mode: 0o640 });
  const scoped = own(scopeFuseFileSystem(remote, () => {}, new AbortController().signal, { creationMask: 0o077 }));
  assert.equal((await scoped.getattr(scoped.root)).permissions, false);
  await writeFuseFile(scoped, "/new", new Uint8Array());
  assert.equal((await statFusePath(scoped, "/new")).mode! & 0o777, 0o644);
  for (const data of [Uint8Array.of(1), toByteSource("two")]) {
    await writeFuseFile(scoped, "/existing", data);
    assert.equal((await statFusePath(scoped, "/existing")).mode! & 0o777, 0o640);
  }
  await assert.rejects(setattrFusePath(scoped, "/existing", { mode: 0o600 }), { code: "ENOTSUP" });
});

test("scoped comparisons retain authority, charge resolution and honor cancellation on either side", async () => {
  const memory = own(createMemoryFuseFileSystem());
  const transport = new MockS3Client({ buckets: ["bucket"] });
  const remote = own(createS3FuseFileSystem({ transport, bucket: "bucket" }));
  await writeFuseFile(memory, "/one", Uint8Array.of(1));
  await writeFuseFile(remote, "/two", Uint8Array.of(2));
  let charges = 0;
  const controller = new AbortController();
  const scoped = own(scopeFuseFileSystem(memory, () => { charges++; }, controller.signal));
  const readonly = own(createReadOnlyFuseFileSystem(scoped));
  const left = await resolveFusePath(readonly, "/one"), right = await resolveFusePath(remote, "/two");
  try {
    const before = charges, requests = transport.requests.length;
    assert.equal(await compareFuseInodes(readonly, left.ino, remote, right.ino, {}), undefined);
    assert.equal(await compareFuseInodes(remote, right.ino, readonly, left.ino, {}), undefined);
    assert.equal(charges - before, 2);
    assert.equal(transport.requests.length, requests);
    controller.abort(false);
    await assert.rejects(compareFuseInodes(remote, right.ino, readonly, left.ino, {}), reason => reason === false);
    await assert.rejects(compareFuseInodes(readonly, left.ino, remote, right.ino, {}), reason => reason === false);
    assert.equal(charges - before, 2);
  } finally { await right.forget(); await left.forget(); }
});

async function streamFixture() {
  const memory = own(createMemoryFuseFileSystem({ maxMetadataUnits: 4 }));
  await writeFuseFile(memory, "/file", Uint8Array.of(7, 8));
  const controller = new AbortController();
  const charge = vi.fn();
  const scoped = own(scopeFuseFileSystem(memory, charge, controller.signal));
  const releaseHandle = memory.release;
  const read = vi.spyOn(memory, "read"), release = vi.spyOn(memory, "release"), forget = vi.spyOn(memory, "forget");
  const stream = readFuseFileStream(scoped, "/file", { chunkSize: 1 });
  return { memory, scoped, controller, charge, read, release, releaseHandle, forget, stream };
}

for (const reason of [null, false, 0, "", NaN]) {
  test(`scope cancellation ${String(reason)} prevents another read and retires the stream`, async () => {
    const { memory, stream, controller, charge, read, release, forget } = await streamFixture();
    assert.deepEqual(await stream.next(), { done: false, value: Uint8Array.of(7) });
    const admissions = charge.mock.calls.length;
    controller.abort(reason);
    await assert.rejects(stream.next(), error => Object.is(error, reason));
    assert.equal(charge.mock.calls.length, admissions);
    assert.equal(read.mock.calls.length, 1);
    assert.equal(release.mock.calls.length, 1);
    assert.equal(forget.mock.calls.length, 1);
    await removeFusePath(memory, "/file");
    await mkdirFusePath(memory, "/reclaimed");
    await stream.return(undefined);
    assert.equal(release.mock.calls.length, 1);
  });
}

test("a read completing after cancellation cannot publish bytes and retires its handles", async () => {
  const { memory, stream, controller, read, release, forget } = await streamFixture();
  const entered = Promise.withResolvers<void>(), result = Promise.withResolvers<Uint8Array>();
  read.mockImplementationOnce(() => { entered.resolve(); return result.promise; });
  const pending = stream.next();
  await entered.promise;
  controller.abort(0);
  result.resolve(Uint8Array.of(7));
  await assert.rejects(pending, reason => reason === 0);
  assert.equal(release.mock.calls.length, 1);
  assert.equal(forget.mock.calls.length, 1);
  await removeFusePath(memory, "/file");
  await mkdirFusePath(memory, "/reclaimed");
});

test("a stream's cancellation remains primary when handle cleanup rejects", async () => {
  const { stream, controller, release, forget } = await streamFixture();
  assert.deepEqual((await stream.next()).value, Uint8Array.of(7));
  release.mockImplementationOnce(async () => { throw 0; });
  controller.abort(false);
  await assert.rejects(stream.next(), reason => reason === false);
  assert.equal(release.mock.calls.length, 1);
  assert.equal(forget.mock.calls.length, 1);
  await stream.return(undefined);
  assert.equal(release.mock.calls.length, 1);
});

test("return before first advancement acquires no inode or handle", async () => {
  const { stream, charge, read, release, forget } = await streamFixture();
  assert.deepEqual(await stream.return(undefined), { done: true, value: undefined });
  assert.deepEqual(await stream.next(), { done: true, value: undefined });
  assert.equal(charge.mock.calls.length, 0);
  assert.equal(read.mock.calls.length, 0);
  assert.equal(release.mock.calls.length, 0);
  assert.equal(forget.mock.calls.length, 0);
});

test("return signals an opaque in-flight read immediately and retires it before closing", async () => {
  const { stream, read, release, forget } = await streamFixture();
  const entered = Promise.withResolvers<AbortSignal>(), payload = Promise.withResolvers<Uint8Array>();
  read.mockImplementationOnce((_ino, _fh, _offset, _size, options) => {
    entered.resolve(options!.signal!);
    return payload.promise;
  });
  const pending = stream.next();
  const signal = await entered.promise;
  const closing = stream.return(undefined);
  try {
    assert.equal(signal.aborted, true);
    assert.equal(release.mock.calls.length, 0);
    assert.equal(forget.mock.calls.length, 0);
  } finally { payload.resolve(Uint8Array.of(7)); }
  assert.deepEqual(await pending, { done: true, value: undefined });
  assert.deepEqual(await closing, { done: true, value: undefined });
  assert.equal(release.mock.calls.length, 1);
  assert.equal(forget.mock.calls.length, 1);
});

const closeOutcomes = [
  { failed: false, reason: undefined },
  ...[undefined, null, false, 0, "", NaN].map(reason => ({ failed: true, reason })),
];
for (const pendingRead of [false, true]) for (const outcome of closeOutcomes) {
  test(`early return drains native cleanup with pending read=${pendingRead}, ${outcome.failed ? "failure " + String(outcome.reason) : "success"}`, async () => {
    const { memory, stream, read, release, releaseHandle, forget } = await streamFixture();
    const started = Promise.withResolvers<void>(), bytes = Promise.withResolvers<Uint8Array>();
    const releasing = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
    release.mockImplementationOnce(async (...args) => {
      releasing.resolve();
      await finish.promise;
      await releaseHandle.call(memory, ...args);
      if (outcome.failed) throw outcome.reason;
    });
    assert.deepEqual((await stream.next()).value, Uint8Array.of(7));
    read.mockImplementationOnce((_ino, _fh, _offset, _size, options) => {
      started.resolve();
      options?.signal?.addEventListener("abort", () => bytes.resolve(Uint8Array.of(8)), { once: true });
      return bytes.promise;
    });
    const pending = pendingRead ? stream.next() : undefined;
    if (pending) await started.promise;
    const first = stream.return(undefined), second = stream.return(undefined);
    const beforeClose = [first, second, ...(pending ? [pending] : [])];
    let settled = false;
    const observed = Promise.allSettled(beforeClose).then(results => { settled = true; return results; });
    try {
      await releasing.promise;
      assert.equal(settled, false);
      assert.equal(release.mock.calls.length, 1);
      assert.equal(forget.mock.calls.length, 0);
    } finally {
      bytes.resolve(Uint8Array.of(8));
      finish.resolve();
    }
    for (const result of await observed) {
      if (outcome.failed) {
        assert.equal(result.status, "rejected");
        assert.ok(Object.is(result.reason, outcome.reason));
      } else {
        assert.deepEqual(result, { status: "fulfilled", value: { done: true, value: undefined } });
      }
    }
    assert.equal(read.mock.calls.length, pendingRead ? 2 : 1);
    assert.equal(release.mock.calls.length, 1);
    assert.equal(forget.mock.calls.length, 1);
  });
}

test("overlapping caller signals cancel their own reads while the scope can cancel all", async () => {
  const { scoped, controller, read } = await streamFixture();
  const file = await openFuseFile(scoped, "/file", { flag: "r" });
  try {
    const signals: AbortSignal[] = [];
    read.mockImplementation((_ino, _fh, _offset, _size, options) => new Promise((_resolve, reject) => {
      const signal = options!.signal!;
      signals.push(signal);
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }));
    const first = new AbortController(), second = new AbortController();
    const pending = [first, second, first, second].map(caller => scoped.read(file.ino, file.fh, 0n, 1, { signal: caller.signal }));
    const results = Promise.allSettled(pending);
    assert.equal(signals.length, 4);
    first.abort("first stopped");
    assert.deepEqual(signals.map(signal => signal.aborted), [true, false, true, false]);
    await Promise.allSettled([pending[0], pending[2]]);
    controller.abort("scope stopped");
    assert.deepEqual(await results, ["first stopped", "scope stopped", "first stopped", "scope stopped"].map(reason => ({ status: "rejected", reason })));
  } finally { await file.release(); }
});

for (const first of ["caller", "scope"] as const) for (const reason of [false, null, 0, "", NaN]) {
  test(`an admitted read preserves the first ${first} abort reason ${String(reason)}`, async () => {
    const { scoped, controller, read } = await streamFixture();
    const file = await openFuseFile(scoped, "/file", { flag: "r" });
    const caller = new AbortController();
    const entered = Promise.withResolvers<AbortSignal>();
    const payload = Promise.withResolvers<Uint8Array>();
    read.mockImplementationOnce((_ino, _fh, _offset, _size, options) => {
      entered.resolve(options!.signal!);
      return payload.promise;
    });
    try {
      const pending = scoped.read(file.ino, file.fh, 0n, 1, { signal: caller.signal });
      const effective = await entered.promise;
      const [earlier, later] = first === "caller" ? [caller, controller] : [controller, caller];
      earlier.abort(reason);
      later.abort("later");
      assert.ok(Object.is(effective.reason, reason));
      payload.resolve(Uint8Array.of(7));
      await assert.rejects(pending, error => Object.is(error, reason));
    } finally { payload.resolve(Uint8Array.of(7)); await file.release(); }
  });
}

test("scoped mkdir masks the default mode and preserves explicit directory modes", async () => {
  const memory = own(createMemoryFuseFileSystem());
  const scoped = own(scopeFuseFileSystem(memory, () => {}, new AbortController().signal, { creationMask: 0o077 }));
  for (const mode of [0o755, 0o777]) {
    await mkdirFusePath(scoped, `/explicit-${mode}`, { mode });
    assert.equal((await statFusePath(memory, `/explicit-${mode}`)).mode! & 0o777, mode);
  }
  await mkdirFusePath(scoped, "/directory");
  assert.equal((await statFusePath(memory, "/directory")).mode! & 0o777, 0o700);
});
