import assert from "node:assert/strict";
import test from "node:test";
import { defaultStorageCacheBytes, PagedStorageCache } from "@poe-code/safe-fs/storage";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { type CommandContext, toByteSource } from "safe-bash-contracts";
import { resolveSortLimits } from "./options.js";
import { SortRecord, SortStorage } from "./records.js";
import { SortRuns } from "./runs.js";
import { createSortCommand } from "./index.js";

function context(): CommandContext {
  return {
    command: "sort", args: [], fs: createMemoryFuseFileSystem(), cwd: "/", env: {},
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} },
  };
}

for (const memoryBytes of [undefined, 1024 * 1024, 8 * 1024 * 1024]) {
  test(`record and run stores share the effective cache (${memoryBytes ?? "inherited"})`, async t => {
    const ctx = context();
    const resources = new SortStorage(ctx, resolveSortLimits(memoryBytes === undefined ? {} : { memoryBytes }));
    const opened = ctx.fs.createAnonymous = t.mock.fn(ctx.fs.createAnonymous!);
    const released = t.mock.method(ctx.fs, "release");
    const pageBytes = new PagedStorageCache().pageBytes;
    const capacity = memoryBytes === undefined ? defaultStorageCacheBytes
      : Math.floor(memoryBytes / (4 * pageBytes)) * pageBytes;
    const caches = new Set<PagedStorageCache>();
    let peak = 0;
    const retain = PagedStorageCache.prototype.retain;
    t.mock.method(PagedStorageCache.prototype, "retain", function (this: PagedStorageCache, ...args: Parameters<typeof retain>) {
      retain.apply(this, args);
      caches.add(this);
      peak = Math.max(peak, [...caches].reduce((bytes, cache) => bytes + cache.residentBytes, 0));
    });
    const first = resources.acquire(), second = resources.acquire();
    try {
      // Fill two live stores exactly to the aggregate capacity, including sentinels.
      await first.append(new Uint8Array(capacity / 2 - 8).fill(37));
      await second.append(new Uint8Array(capacity / 2 - 8).fill(42));
      assert.equal(opened.mock.callCount(), 0, "omitted store capacity must inherit the shared budget");
      const runs = new SortRuns(resources, async () => 0);
      const run = await runs.save((async function* () { yield new SortRecord(1, Uint8Array.of(99), undefined, 0); })());
      assert.ok(opened.mock.callCount() > 0, "run storage must evict from the same cache");
      assert.equal(caches.size, 1);
      assert.equal(peak, capacity);
      assert.deepEqual(await first.read(8, 1), Uint8Array.of(37));
      assert.deepEqual(await second.read(8, 1), Uint8Array.of(42));
      for await (const record of runs.read(run)) assert.deepEqual(await record.materialize(), Uint8Array.of(99));
    } finally { await resources.close(); }
    assert.equal(released.mock.callCount(), opened.mock.callCount());
    for (const cache of caches) assert.equal(cache.residentBytes, 0);
  });
}

test("explicit per-store page capacities remain supported", async t => {
  const ctx = context(), resources = new SortStorage(ctx, resolveSortLimits());
  const opened = ctx.fs.createAnonymous = t.mock.fn(ctx.fs.createAnonymous!);
  const store = resources.acquire(2), pageBytes = new PagedStorageCache().pageBytes;
  try {
    await store.append(new Uint8Array(2 * pageBytes - 8).fill(7));
    assert.equal(opened.mock.callCount(), 0);
    await store.append(Uint8Array.of(8));
    assert.equal(opened.mock.callCount(), 1);
    assert.deepEqual(await store.read(8, 1), Uint8Array.of(7));
    assert.deepEqual(await store.read(2 * pageBytes, 1), Uint8Array.of(8));
    for (const pages of [0, -1, 1.5, NaN, Infinity]) assert.throws(() => resources.acquire(pages), RangeError);
  } finally { await resources.close(); }
});

test("an explicit working budget can exceed the inherited store capacity", async t => {
  const ctx = context(), memoryBytes = 8 * defaultStorageCacheBytes;
  const resources = new SortStorage(ctx, resolveSortLimits({ memoryBytes }));
  const opened = ctx.fs.createAnonymous = t.mock.fn(ctx.fs.createAnonymous!);
  const store = resources.acquire(), capacity = memoryBytes / 4;
  try {
    await store.append(new Uint8Array(capacity - 8).fill(37));
    assert.equal(opened.mock.callCount(), 0);
    await store.append(Uint8Array.of(42));
    assert.equal(opened.mock.callCount(), 1);
    assert.deepEqual(await store.read(8, 1), Uint8Array.of(37));
    assert.deepEqual(await store.read(capacity, 1), Uint8Array.of(42));
  } finally { await resources.close(); }
});

test("only supplied sort memory limits are validated", () => {
  assert.equal(resolveSortLimits().memoryBytes, undefined);
  for (const memoryBytes of [0, -1, 1.5, NaN, Infinity, 1024 * 1024 - 1]) {
    assert.throws(() => resolveSortLimits({ memoryBytes }), /memory budget/);
  }
  assert.equal(resolveSortLimits({ memoryBytes: 1024 * 1024 }).memoryBytes, 1024 * 1024);
});

for (const size of ["0", "1b", "1K", "2048", "2M", "50%", "12.5%", "1T"]) {
  test(`buffer hint ${size} sorts records`, async () => {
    const ctx = context(), output: Uint8Array[] = [], errors: Uint8Array[] = [];
    const result = await createSortCommand().execute({
      ...ctx, args: ["--buffer-size", size], stdin: toByteSource("b\na\n"),
      stdout: { async write(bytes) { output.push(new Uint8Array(bytes)); } },
      stderr: { async write(bytes) { errors.push(new Uint8Array(bytes)); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(output).toString(), "a\nb\n");
    assert.equal(Buffer.concat(errors).toString(), "");
  });
}

for (const args of [[], ["-S", "2M"], ["--buffer-size=2M"], ["-S", "2048"], ["-S", "2097152b"], ["-S", "200%"]]) {
  test(`command honors the SDK budget and CLI precedence (${args.join(" ") || "SDK"})`, async t => {
    const ctx = context(), memoryBytes = 1024 * 1024;
    const capacity = (args.length ? 2 * memoryBytes : memoryBytes) / 4;
    const input = new Uint8Array(capacity + 16 * 1024).fill(97);
    input[input.length - 1] = 10;
    const caches = new Set<PagedStorageCache>();
    const retain = PagedStorageCache.prototype.retain;
    let peak = 0;
    t.mock.method(PagedStorageCache.prototype, "retain", function (this: PagedStorageCache, ...args: Parameters<typeof retain>) {
      retain.apply(this, args);
      caches.add(this);
      peak = Math.max(peak, this.residentBytes);
    });
    const opened = ctx.fs.createAnonymous = t.mock.fn(ctx.fs.createAnonymous!);
    const released = t.mock.method(ctx.fs, "release");
    const output: Uint8Array[] = [];
    const result = await createSortCommand({ limits: { memoryBytes } }).execute({
      ...ctx, args, stdin: toByteSource(input), stdout: { async write(bytes) { output.push(new Uint8Array(bytes)); } },
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(Buffer.concat(output), Buffer.from(input));
    assert.equal(caches.size, 1);
    assert.equal(peak, capacity);
    assert.ok(opened.mock.callCount() > 0);
    assert.equal(released.mock.callCount(), opened.mock.callCount());
    for (const cache of caches) assert.equal(cache.residentBytes, 0);
  });
}

for (const first of ["source", "cleanup"] as const) {
  test(`storage cancellation retains the first reason (${first})`, async () => {
    const controller = new AbortController(), reason = new Error("source stopped");
    const resources = new SortStorage({ ...context(), signal: controller.signal }, resolveSortLimits());
    resources.throwIfAborted();
    if (first === "source") controller.abort(reason);
    await resources.close();
    const firstReason = resources.context.signal.reason;
    if (first === "cleanup") controller.abort(reason);
    assert.throws(() => resources.throwIfAborted(), error => error === firstReason);
    if (first === "source") assert.equal(firstReason, reason);
  });
}

test("storage observes source cancellation inside an earlier abort listener", async () => {
  const controller = new AbortController(), reason = new Error("source stopped");
  let observed: unknown;
  controller.signal.addEventListener("abort", event => {
    event.stopImmediatePropagation();
    try { resources.throwIfAborted(); } catch (error) { observed = error; }
  });
  const resources = new SortStorage({ ...context(), signal: AbortSignal.any([controller.signal]) }, resolveSortLimits());
  try {
    controller.abort(reason);
    assert.equal(observed, reason);
    assert.throws(() => resources.throwIfAborted(), error => error === reason);
  } finally { await resources.close(); }
});
