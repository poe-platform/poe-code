import { expect, it } from "vitest";
import { createDeviceFuseFileSystem } from "../src/fs/devices/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { openFuseFile, readFuseFileStream, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<Value>((complete, fail) => { resolve = complete; reject = fail; });
  return { promise, resolve, reject };
}

it("advertises independent null writers and completes one while another remains open", async () => {
  const view = createDeviceFuseFileSystem(createMemoryFuseFileSystem());
  const started = deferred<void>();
  const release = deferred<void>();
  let firstClosed = false;
  const first = writeFuseFile(view, "/dev/null", (async function* () {
    started.resolve();
    await release.promise;
    yield new Uint8Array([1]);
  })()).then(() => { firstClosed = true; });
  await started.promise;
  try {
    await writeFuseFile(view, "/dev/null", (async function* () { yield new Uint8Array([2]); })());
    expect(firstClosed).toBe(false);
    expect((await statFusePath(view, "/dev/null")).size).toBe(0n);
  } finally { release.resolve(); await first; }
});

it("closes a late native read acquisition without pulling and awaits cleanup", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/ordinary", Uint8Array.of(1));
  const opened = deferred<void>(), acquiring = deferred<void>(), cleanup = deferred<void>(), closing = deferred<void>();
  const open = backing.openSnapshot!, release = backing.release;
  let reads = 0, releases = 0;
  backing.openSnapshot = async (...args) => { const fh = await open(...args); acquiring.resolve(); await opened.promise; return fh; };
  backing.read = async () => { reads++; throw new Error("closed acquisition must not read"); };
  backing.release = async (...args) => { releases++; closing.resolve(); await cleanup.promise; await release(...args); };
  const view = createDeviceFuseFileSystem(backing);
  const iterator = readFuseFileStream(view, "/ordinary")[Symbol.asyncIterator]();
  const next = iterator.next();
  await acquiring.promise;
  let settled = false;
  const closed = iterator.return(undefined).then(() => { settled = true; });
  opened.resolve();
  await closing.promise;
  expect(reads).toBe(0); expect(releases).toBe(1); expect(settled).toBe(false);
  cleanup.resolve();
  expect(await next).toMatchObject({ done: true });
  await closed; await iterator.return(undefined);
  expect(releases).toBe(1);
  await view.destroy(); await backing.destroy();
});

for (const reason of [false, null]) it(`awaits retained copy cleanup after abort ${String(reason)}`, async () => {
  const controller = new AbortController();
  const reading = deferred<void>(), closing = deferred<void>(), cleanup = deferred<void>();
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/ordinary", Uint8Array.of(1));
  const release = backing.release;
  let closed = 0, settled = false;
  backing.read = async (_ino, _fh, _offset, _size, options) => {
    reading.resolve();
    const signal = options!.signal!;
    signal.throwIfAborted();
    return new Promise<Uint8Array>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  };
  backing.release = async (...args) => { closed++; closing.resolve(); await cleanup.promise; await release(...args); throw new Error("secondary cleanup"); };
  const view = createDeviceFuseFileSystem(backing);
  const operation = writeFuseFile(view, "/dev/null", readFuseFileStream(view, "/ordinary", { signal: controller.signal }), { signal: controller.signal }).then(
    () => { settled = true; return { ok: true }; }, error => { settled = true; return { error }; },
  );
  await reading.promise;
  controller.abort(reason);
  await closing.promise;
  expect(settled).toBe(false);
  cleanup.resolve();
  expect(await operation).toEqual({ error: reason });
  expect(closed).toBe(1);
  await view.destroy(); await backing.destroy();
});

it("closes retained handles acquired concurrently with cancellation without reading", async () => {
  const controller = new AbortController();
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/ordinary", Uint8Array.of(1));
  const open = backing.open, release = backing.release;
  let reads = 0, closed = 0;
  backing.open = async (...args) => { const fh = await open(...args); controller.abort(0); return fh; };
  backing.read = async () => { reads++; return new Uint8Array(); };
  backing.release = async (...args) => { closed++; await release(...args); };
  const view = createDeviceFuseFileSystem(backing);
  await expect(openFuseFile(view, "/ordinary", { flag: "r", signal: controller.signal })).rejects.toBe(0);
  expect(reads).toBe(0); expect(closed).toBe(1);
  await view.destroy(); await backing.destroy();
});

for (const reason of [null, false, 0, "", NaN, new Error("stop")]) it(`awaits exactly one owned producer return on abort ${String(reason)}`, async () => {
  const view = createDeviceFuseFileSystem(createMemoryFuseFileSystem());
  const controller = new AbortController();
  const started = deferred<void>();
  const pending = deferred<IteratorResult<Uint8Array>>();
  const returning = deferred<void>();
  const cleanup = deferred<void>();
  let returns = 0;
  let settled = false;
  const operation = writeFuseFile(view, "/dev/null", { [Symbol.asyncIterator]() { return {
    next() { started.resolve(); return pending.promise; },
    async return() { returns++; returning.resolve(); await cleanup.promise; throw new Error("cleanup secondary"); },
  }; } }, { signal: controller.signal }).then(() => { settled = true; return { ok: true }; }, error => { settled = true; return { error }; });
  await started.promise;
  controller.abort(reason);
  await returning.promise;
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(settled).toBe(false);
  cleanup.resolve();
  expect(await operation).toEqual({ error: reason });
  expect(returns).toBe(1);
  pending.reject(new Error("late producer failure"));
});

it("yields cooperatively for empty and large chunks without retaining input", async () => {
  for (const chunk of [new Uint8Array(), new Uint8Array(1024 * 1024)]) {
    const view = createDeviceFuseFileSystem(createMemoryFuseFileSystem());
    const controller = new AbortController();
    let closed = false;
    let pulls = 0;
    const reason = new Error("fair cancellation");
    const timer = setTimeout(() => controller.abort(reason), 0);
    const source = (async function* () { try { while (pulls < 256) { pulls++; yield chunk; } } finally { closed = true; } })();
    try { await expect(writeFuseFile(view, "/dev/null", source, { signal: controller.signal })).rejects.toBe(reason); }
    finally { clearTimeout(timer); }
    expect(closed).toBe(true);
    expect(pulls).toBeGreaterThan(0);
    expect(pulls).toBeLessThanOrEqual(256);
  }
});

it("does not acquire a producer for exclusive creation or pre-abort", async () => {
  const view = createDeviceFuseFileSystem(createMemoryFuseFileSystem());
  const source = { [Symbol.asyncIterator](): AsyncIterator<Uint8Array> { throw new Error("must not acquire"); } };
  for (const flag of ["wx", "ax"] as const) await expect(writeFuseFile(view, "/dev/null", source, { flag })).rejects.toMatchObject({ code: "EEXIST" });
  const controller = new AbortController(); controller.abort(false);
  await expect(writeFuseFile(view, "/dev/null", source, { signal: controller.signal })).rejects.toBe(false);
});

it("awaits producer return after EOF and preserves falsey producer errors over cleanup failure", async () => {
  const view = createDeviceFuseFileSystem(createMemoryFuseFileSystem());
  for (const primary of [undefined, false, null, 0, ""]) {
    const started = deferred<void>();
    const cleanup = deferred<void>();
    let returns = 0;
    let settled = false;
    const operation = writeFuseFile(view, "/dev/null", { [Symbol.asyncIterator]() { return {
      async next() { if (primary !== undefined) throw primary; return { done: true as const, value: undefined }; },
      async return() { returns++; started.resolve(); await cleanup.promise; throw new Error("cleanup failure"); },
    }; } }).then(() => { settled = true; return undefined; }, error => { settled = true; return error; });
    await Promise.race([started.promise, operation.then(() => { throw new Error("write settled without returning its producer"); })]);
    expect(settled).toBe(false);
    cleanup.resolve();
    const error = await operation;
    if (primary === undefined) expect(error).toMatchObject({ message: "cleanup failure" });
    else expect(error).toBe(primary);
    expect(returns).toBe(1);
  }
});

it("preserves a falsey abort arriving during awaited producer cleanup", async () => {
  const view = createDeviceFuseFileSystem(createMemoryFuseFileSystem());
  const controller = new AbortController();
  const returning = deferred<void>();
  const cleanup = deferred<void>();
  const operation = writeFuseFile(view, "/dev/null", { [Symbol.asyncIterator]() { return {
    async next() { return { done: true as const, value: undefined }; },
    async return() { returning.resolve(); await cleanup.promise; throw new Error("cleanup secondary"); },
  }; } }, { signal: controller.signal }).then(() => "unexpected success", error => error);
  await Promise.race([returning.promise, operation.then(() => { throw new Error("write settled without returning its producer"); })]);
  controller.abort(false);
  cleanup.resolve();
  expect(await operation).toBe(false);
});
