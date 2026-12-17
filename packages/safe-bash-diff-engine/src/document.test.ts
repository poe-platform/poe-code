import { readFuseDirectory } from "@poe-code/safe-fs/core";
import { defaultStorageCacheBytes, PagedStorageCache } from "@poe-code/safe-fs/storage";
import type { FuseFileHandle } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import { type FuseFileSystem, createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { Budget } from "./shared.js";
import { IndexedDocument, closeDocumentResources } from "./document.js";

test("repeated short-line comparisons reuse bounded bytes without skipping work charges", async t => {
  const controller = new AbortController();
  const budget = new Budget({ command: "diff", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: controller.signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
  }, { maxWork: 100_000 });
  const left = new IndexedDocument(budget), right = new IndexedDocument(budget);
  try {
    const text = "same\n".repeat(513) + "x".repeat(128) + "\n";
    await left.load(toByteSource(text)); await right.load(toByteSource(text));
    const leftRead = t.mock.method(left.data, "read"), rightRead = t.mock.method(right.data, "read");
    const before = budget.remainingWork;
    assert.equal(await left.equal(0, right, 0), true);
    const after = budget.remainingWork;
    assert.equal(await left.equal(0, right, 0), true);
    assert.equal(before - after, after - budget.remainingWork);
    assert.equal(leftRead.mock.callCount(), 1);
    assert.equal(rightRead.mock.callCount(), 1);
    for (let position = 1; position < 513; position++) assert.equal(await left.equal(position, right, position), true);
    const reads = leftRead.mock.callCount();
    assert.equal(await left.equal(0, right, 0), true);
    assert.equal(leftRead.mock.callCount(), reads + 1, "evicted lines must be loaded again");
    const longReads = leftRead.mock.callCount();
    assert.equal(await left.equal(513, right, 513), true);
    assert.equal(await left.equal(513, right, 513), true);
    assert.equal(leftRead.mock.callCount(), longReads + 2, "long lines must not grow the cache");
    const reason = new Error("cancel cached comparison");
    controller.abort(reason);
    await assert.rejects(left.equal(0, right, 0), error => error === reason);
  } finally { await closeDocumentResources([left, right]); }
});

test("cached short lines still compare exact bytes when line hashes collide", async t => {
  const budget = new Budget({ command: "diff", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
  }, {});
  const document = new IndexedDocument(budget);
  try {
    await document.load(toByteSource("alpha\nbravo\n"));
    const line = document.line.bind(document);
    t.mock.method(document, "line", async (position: number) => ({ ...await line(position), hash: 7 }));
    assert.equal(await document.equal(0, document, 1), false);
    assert.equal(await document.equal(0, document, 1), false);
    assert.equal(await document.equal(0, document, 0), true);
    assert.equal(await document.equal(1, document, 1), true);
  } finally { await document.close(); }
});

for (const longLine of [false, true]) test(`document spills bytes and line indexes through caller storage: longLine=${longLine}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let opened = 0, closed = 0, written = 0, inFlight = 0, peak = 0;
  const core = fs, anonymous = new Set<FuseFileHandle>();
  const view: FuseFileSystem = {
    ...core,
    async createAnonymous(...args) {
      const entry = await core.createAnonymous!(...args); opened++; anonymous.add(entry.fh); return entry;
    },
    async write(...args) {
      assert.ok(args[3].byteLength <= 16384);
      inFlight += args[3].byteLength; peak = Math.max(peak, inFlight);
      try { const count = await core.write!(...args); written += count; return count; }
      finally { inFlight -= args[3].byteLength; }
    },
    async release(...args) {
      if (anonymous.delete(args[1])) closed++;
      return core.release(...args);
    },
  };
  const budget = new Budget({ command: "diff", args: [], cwd: "/", env: {}, fs: view,
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
  }, {});
  const document = new IndexedDocument(budget, 1);
  const chunk = new Uint8Array(16384);
  try {
    await document.load((async function* () {
      for (let i = 0; i < 4; i++) { chunk.fill(longLine ? 65 : 10); yield chunk; }
      chunk.fill(255); // Retained source views must not change staged bytes.
    })());
    assert.equal(document.size, 65536);
    assert.equal(document.length, longLine ? 1 : 65536);
    const first = await document.line(0), last = await document.line(document.length - 1);
    assert.equal(first.start, 0);
    assert.equal(last.end, 65536);
    let total = 0;
    for await (const bytes of document.range(0, document.size)) {
      assert.ok(bytes.byteLength <= 16384);
      assert.ok(bytes.every(byte => byte === (longLine ? 65 : 10)));
      total += bytes.byteLength;
    }
    assert.equal(total, 65536);
    assert.ok(opened >= (longLine ? 1 : 2));
    assert.ok(written > 16384, "spilled data must reach caller storage, not another RAM cache");
    assert.equal(peak, 16384);
  } finally { await document.close(); }
  assert.equal(closed, opened);
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

test("cleanup drains other resources before exposing a close failure", async () => {
  const failure = new Error("close failure");
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  let finished = false;
  const closing = closeDocumentResources([
    { async close() { throw failure; } },
    { async close() { await delayed; finished = true; } },
  ]);
  await Promise.resolve();
  assert.equal(finished, false);
  release();
  await assert.rejects(closing, error => error instanceof AggregateError && error.errors[0] === failure);
  assert.equal(finished, true);
});

for (const kind of ["bytes", "index"] as const) for (const overflow of [false, true]) {
  test(`document ${kind} inherits the storage byte budget: overflow=${overflow}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const opened = t.mock.fn(fs.createAnonymous!);
    fs.createAnonymous = opened;
    const released = t.mock.method(fs, "release");
    const budget = new Budget({ command: "diff", args: [], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
    }, {});
    const document = new IndexedDocument(budget);
    const length = (kind === "bytes" ? defaultStorageCacheBytes - 8 : Math.floor((defaultStorageCacheBytes - 8) / 12)) + Number(overflow);
    try {
      assert.equal(opened.mock.callCount(), 0, "storage is allocated lazily");
      await document.load(toByteSource((kind === "bytes" ? "x" : "\n").repeat(length)));
      assert.equal(opened.mock.callCount(), Number(overflow), "only exceeding the inherited capacity spills");
      assert.equal((await document.line(document.length - 1)).end, length);
      assert.deepEqual(await document.data.read(8, 1), new Uint8Array([kind === "bytes" ? 120 : 10]));
    } finally { await document.close(); await budget.close(); }
    assert.equal(released.mock.callCount(), opened.mock.callCount());
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  });
}

for (const pageBytes of [16384, 65536]) test(`documents share an explicit one-page budget with ${pageBytes}-byte pages`, async t => {
  const fs = createMemoryFuseFileSystem(), cache = new PagedStorageCache(1, pageBytes);
  const controller = new AbortController();
  const budget = new Budget({ command: "diff", args: [], cwd: "/", env: {}, fs,
    signal: controller.signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
  }, {});
  const documentBudget = { context: budget.context, documentCache: cache,
    step: budget.step.bind(budget), checkpoint: budget.checkpoint.bind(budget) };
  const opened = t.mock.fn(fs.createAnonymous!), released = t.mock.method(fs, "release");
  fs.createAnonymous = opened;
  const left = new IndexedDocument(documentBudget), right = new IndexedDocument(documentBudget);
  try {
    assert.equal(cache.residentBytes, 0);
    const text = "same\n".repeat(Math.ceil(pageBytes / 5));
    await left.load(toByteSource(text)); await right.load(toByteSource(text));
    assert.equal(cache.residentBytes, pageBytes);
    assert.equal(opened.mock.callCount(), 4, "both documents spill their bytes and indexes through the same pool");
    assert.equal(await left.equal(0, right, 0), true);
    assert.equal(await left.equal(left.length - 1, right, right.length - 1), true);
    assert.equal(cache.residentBytes, pageBytes);
    const reason = new Error("cancel shared document replay");
    controller.abort(reason);
    await assert.rejects(left.range(0, left.size)[Symbol.asyncIterator]().next(), error => error === reason);
  } finally { await closeDocumentResources([left, right]); await budget.close(); }
  assert.equal(cache.residentBytes, 0);
  assert.equal(released.mock.callCount(), opened.mock.callCount());
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

for (const pages of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
  test(`documents reject an invalid explicit page budget: ${pages}`, async () => {
    const budget = new Budget({ command: "diff", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
    }, {});
    try { assert.throws(() => new IndexedDocument(budget, pages), RangeError); }
    finally { await budget.close(); }
  });
}

for (const count of [1023, 1024, 1025, 4097]) test(`mixed line records survive buffer and page boundaries: ${count}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const budget = new Budget({ command: "diff", args: [], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
  }, { maxWork: 100_000 });
  const document = new IndexedDocument(budget, 1);
  const records = Array.from({ length: count }, (_, i) => Buffer.from("é".repeat(i % 6) + "z" +
    (i === count - 1 ? "" : ["\r", "\r\n", "\n"][i % 3])));
  const bytes = Buffer.concat(records);
  try {
    await document.load((async function* () {
      for (let offset = 0; offset < bytes.length; offset += 1021) yield bytes.subarray(offset, offset + 1021);
    })(), "universal");
    assert.equal(document.length, count);
    assert.equal(budget.remainingWork, 100_000 - bytes.length);
    let end = bytes.length;
    for (let i = count - 1; i >= 0; i--) {
      const record = records[i]!;
      let hash = 2166136261;
      for (const byte of record) hash = Math.imul(hash ^ byte, 16777619) >>> 0;
      assert.deepEqual(await document.line(i), { start: end - record.length, end, hash });
      end -= record.length;
    }
    assert.equal((await document.line(count - 1)).end, bytes.length, "evicted tail records remain readable");
    assert.equal((await document.line(0)).start, 0);
  } finally { await document.close(); await budget.close(); }
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

for (const ending of ["\n", "\r", ""]) for (const cancel of [false, true]) {
  test(`document retires a failed index flush: ending=${JSON.stringify(ending)}, cancel=${cancel}`, async t => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const opened = t.mock.fn(fs.createAnonymous!), released = t.mock.method(fs, "release");
    fs.createAnonymous = opened;
    const reason = new Error("index flush failed");
    fs.write = t.mock.fn(async () => {
      await Promise.resolve();
      if (cancel) controller.abort(reason);
      throw reason;
    });
    const budget = new Budget({ command: "diff", args: [], cwd: "/", env: {}, fs,
      signal: controller.signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
    }, {});
    const document = new IndexedDocument(budget, 1);
    let returned = false;
    try {
      await assert.rejects(document.load((async function* () {
        try { yield Buffer.from("x\n".repeat(2047) + "tail" + ending + (ending === "\r" ? "next" : "")); }
        finally { returned = true; }
      })(), "universal"), error => error === reason);
      assert.equal(returned, true);
      assert.equal(opened.mock.callCount(), 1, "the index spills before the short source data");
    } finally { await document.close(); await budget.close(); }
    assert.equal(released.mock.callCount(), opened.mock.callCount());
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  });
}
