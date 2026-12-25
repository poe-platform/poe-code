import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { mkdirFusePath, resolveFusePath } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext, type FuseFileSystem, type FuseInode } from "safe-bash-contracts";
import { openCommandFile } from "safe-bash-contracts/filesystem-descriptor";
import { decodedContext, decodedInput } from "./decoded-input.js";
import { chunkBytes } from "./stream.js";

function accounting() {
  let live = 0, peak = 0;
  return {
    get live() { return live; }, get peak() { return peak; },
    reserve(bytes: number) {
      assert.ok(bytes > 0);
      live += bytes; peak = Math.max(peak, live);
      let released = false;
      return () => { assert.equal(released, false, "double release"); released = true; live -= bytes; };
    },
  };
}

async function fixture(t: test.TestContext, bytes = new TextEncoder().encode("admission")) {
  const core = createMemoryFuseFileSystem();
  await writeFuseFile(core, "/a", bytes);
  await writeFuseFile(core, "/b", bytes);
  await mkdirFusePath(core, "/scratch");
  const stages = new Set<FuseInode>();
  const budget = accounting();
  const controller = new AbortController();
  const cleanups: (() => void | Promise<void>)[] = [];
  const counts = { created: 0, sourceReads: 0, writes: 0, released: 0, forgotten: 0 };
  const fs: FuseFileSystem = { ...core,
    async createAnonymous(...args) {
      const stage = await core.createAnonymous!(...args);
      stages.add(stage.ino); counts.created++;
      return stage;
    },
    async write(...args) { counts.writes++; assert.ok(budget.live >= args[3].length); return core.write!(...args); },
    async read(...args) { if (!stages.has(args[0])) counts.sourceReads++; return core.read(...args); },
    async release(...args) { if (stages.has(args[0])) counts.released++; await core.release(...args); },
    async forget(...args) { if (stages.has(args[0])) counts.forgotten += args[1]; await core.forget(...args); },
  };
  const context: CommandContext = {
    command: "zcmp", args: [], fs, cwd: "/", env: { TMPDIR: "/scratch" }, stdin: toByteSource(""),
    registerCleanup(cleanup) { cleanups.push(cleanup); },
    signal: controller.signal, stdout: { async write() {} }, stderr: { async write() {} }, memoryBudget: budget,
  };
  const decoded = decodedContext(context, {});
  t.after(async () => { for (const cleanup of cleanups) await cleanup(); await core.destroy(); assert.equal(budget.live, 0); });
  return { core, fs, budget, controller, counts, context, decoded, stages };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test("decoded files use caller scratch, bounded windows, short writes and shared same-path loads", async t => {
  const bytes = Uint8Array.from({ length: 3 * chunkBytes + 11 }, (_, index) => index % 251);
  const { core, fs, budget, counts, decoded } = await fixture(t, bytes);
  const parent = await resolveFusePath(core, "/scratch");
  await parent.forget();
  const create = fs.createAnonymous!;
  fs.createAnonymous = async (ino, ...args) => { assert.equal((await core.getattr(ino)).ino, parent.attr.ino); return create(ino, ...args); };
  fs.write = async (ino, fh, offset, data, settings) => {
    counts.writes++;
    assert.ok(data.length <= chunkBytes);
    assert.ok(budget.live >= data.length);
    return core.write!(ino, fh, offset, data.subarray(0, 997), settings);
  };
  const [a, again, b] = await Promise.all([readFuseFile(decoded.fs, "/a"), readFuseFile(decoded.fs, "/a"), readFuseFile(decoded.fs, "/b")]);
  for (const actual of [a, again, b]) assert.deepEqual(actual, bytes);
  assert.equal(counts.created, 2);
  const reads = counts.sourceReads;
  const file = await openCommandFile({ fs: decoded.fs, signal: new AbortController().signal }, "/a", { flag: "r" });
  assert.equal(await file.seekEnd(), BigInt(bytes.length));
  for (const [offset, length] of [[chunkBytes - 3, 10], [2, 7], [2 * chunkBytes + 1, 30]]) {
    assert.deepEqual(await file.read(BigInt(offset!), length!), bytes.subarray(offset, offset! + length!));
    assert.equal(budget.live, length);
  }
  await file.release();
  assert.equal(budget.live, 0);
  assert.equal(counts.sourceReads, reads, "seeks and cached rereads never decode again");
  assert.ok(budget.peak <= 8 * chunkBytes + 4, `bounded concurrent windows: ${budget.peak}`);
  await decoded.fs.destroy();
  assert.equal(counts.released, 2);
  assert.equal(counts.forgotten, 2);
  assert.deepEqual(await readFuseFile(core, "/a"), bytes, "borrowed source survives");
  await assert.rejects(readFuseFile(decoded.fs, "/a"), { code: "EBADF" });
  await decoded.fs.destroy();
});

for (const operation of ["write", "read"] as const) test(`decoded storage retains admission during suspended ${operation}`, async t => {
  const { core, fs, budget, counts, decoded, stages } = await fixture(t);
  const entered = deferred(), resume = deferred();
  const original = fs.write!;
  if (operation === "write") fs.write = async (...args) => { entered.resolve(); await resume.promise; return original(...args); };
  else fs.read = async (...args) => {
    if (stages.has(args[0])) { entered.resolve(); await resume.promise; }
    return core.read(...args);
  };
  const pending = readFuseFile(decoded.fs, "/a");
  await entered.promise;
  const held = budget.live;
  assert.ok(held >= 9);
  await Promise.resolve();
  assert.equal(budget.live, held);
  assert.equal(counts.released, 0);
  resume.resolve();
  assert.deepEqual(await pending, new TextEncoder().encode("admission"));
  assert.equal(budget.live, 0);
});

for (const failure of ["source", "create", "write", "abort", "copy", "zero-write"] as const) test(`decoded load retires incomplete backing after ${failure}`, async t => {
  const { core, fs, budget, counts, controller, decoded } = await fixture(t);
  const reason = new Error(failure);
  let sourceResult: Uint8Array | undefined;
  const read = fs.read;
  fs.read = async (...args) => {
    if (failure === "source") throw reason;
    return sourceResult = await read(...args);
  };
  if (failure === "copy") {
    const original = globalThis.Uint8Array;
    t.mock.method(globalThis, "Uint8Array", new Proxy(original, {
      construct(target, args) { if (args[0] === sourceResult) throw reason; return Reflect.construct(target, args); },
    }));
  }
  if (failure === "create") fs.createAnonymous = async () => { throw reason; };
  if (failure === "write" || failure === "abort" || failure === "zero-write") fs.write = async () => {
    if (failure === "zero-write") return 0;
    if (failure === "abort") controller.abort(reason);
    throw reason;
  };
  await assert.rejects(readFuseFile(decoded.fs, "/a"), failure === "zero-write" ? { code: "EIO" } : error => error === reason);
  t.mock.restoreAll();
  assert.equal(budget.live, 0);
  assert.equal(counts.released, counts.created);
  assert.equal(counts.forgotten, counts.created);
  await assert.rejects(readFuseFile(decoded.fs, "/a"));
  assert.deepEqual(await readFuseFile(core, "/a"), new TextEncoder().encode("admission"));
});

test("decoded-byte accounting counts each loaded path once", async t => {
  const { context, budget, counts } = await fixture(t);
  const decoded = decodedContext(context, { maxDecodedBytes: 17 });
  t.after(() => decoded.fs.destroy());
  await readFuseFile(decoded.fs, "/a");
  await readFuseFile(decoded.fs, "/a");
  await assert.rejects(readFuseFile(decoded.fs, "/b"), /decompression decoded byte limit exceeded/);
  assert.equal(budget.live, 0);
  assert.equal(counts.created, 2);
  assert.equal(counts.released, 1, "failed second backing retires immediately");
});

test("destroy drains a suspended load and retires its anonymous file exactly once", async t => {
  const { core, fs, budget, counts, decoded } = await fixture(t);
  const entered = deferred(), resume = deferred();
  fs.write = async (...args) => { entered.resolve(); await resume.promise; return core.write!(...args); };
  const pending = readFuseFile(decoded.fs, "/a");
  const rejected = assert.rejects(pending, { code: "EBADF" });
  await entered.promise;
  const closing = decoded.fs.destroy();
  assert.equal(counts.released, 0);
  assert.ok(budget.live > 0);
  resume.resolve();
  await Promise.all([closing, rejected]);
  assert.equal(budget.live, 0);
  assert.equal(counts.released, 1);
  assert.equal(counts.forgotten, 1);
});

for (const compressed of [false, true]) test(`read-only storage replays bounded ${compressed ? "gzip" : "plain"} windows and supports backward seeks`, async t => {
  const bytes = Uint8Array.from({ length: chunkBytes + 19 }, (_, index) => index % 251);
  const { fs, context, budget } = await fixture(t, compressed ? gzipSync(bytes) : bytes);
  delete fs.createAnonymous;
  delete fs.write;
  const decoded = decodedContext(context, { maxDecodedBytes: bytes.length });
  t.after(() => decoded.fs.destroy());
  const file = await openCommandFile({ fs: decoded.fs, signal: new AbortController().signal }, "/a", { flag: "r" });
  assert.equal(await file.seekEnd(), BigInt(bytes.length));
  for (const offset of [chunkBytes + 2, 0, 22]) {
    assert.deepEqual(await file.read(BigInt(offset), 5), bytes.subarray(offset, offset + 5));
  }
  await file.release();
  assert.equal(budget.live, 0, "early reader retirement releases replay state");
  assert.deepEqual(await readFuseFile(decoded.fs, "/a"), bytes);
});

test("gzip decoding shares admission and releases a retired stream", async t => {
  const { context, budget } = await fixture(t, gzipSync(new Uint8Array(chunkBytes + 3).fill(65)));
  const iterator = decodedInput(context, {})("/a")[Symbol.asyncIterator]();
  assert.equal((await iterator.next()).done, false);
  assert.ok(budget.live > chunkBytes, "gzip backend and input windows stay admitted");
  await iterator.return?.();
  assert.equal(budget.live, 0);
});

for (const failure of ["read", "read-copy", "abort-read"] as const) test(`decoded reads release windows after ${failure}`, async t => {
  const { core, fs, stages, budget, controller, decoded } = await fixture(t);
  const file = await openCommandFile({ fs: decoded.fs, signal: controller.signal }, "/a", { flag: "r" });
  const reason = new Error(failure);
  let borrowed: Uint8Array | undefined;
  fs.read = async (...args) => {
    assert.ok(stages.has(args[0]));
    assert.ok(budget.live >= 9);
    if (failure === "read") throw reason;
    if (failure === "abort-read") controller.abort(reason);
    return borrowed = await core.read(...args);
  };
  if (failure === "read-copy") {
    const original = globalThis.Uint8Array;
    t.mock.method(globalThis, "Uint8Array", new Proxy(original, {
      construct(target, args) { if (args[0] === borrowed) throw reason; return Reflect.construct(target, args); },
    }));
  }
  await assert.rejects(file.read(0n, 9), error => error === reason);
  t.mock.restoreAll();
  assert.equal(budget.live, 0);
  await file.release();
});

test("decoded resident windows do not scale with cached payload length or file count", async t => {
  const { core, context, budget, counts } = await fixture(t, new Uint8Array(chunkBytes * 5 + 7).fill(65));
  const decoded = decodedContext(context, {}, () => "raw");
  t.after(() => decoded.fs.destroy());
  for (const name of ["/a", "/b", "/a"]) {
    const file = await openCommandFile({ fs: decoded.fs, signal: context.signal }, name, { flag: "r" });
    assert.equal((await file.read(BigInt(chunkBytes * 5), 7)).length, 7);
    assert.equal(budget.live, 7);
    await file.release();
    assert.equal(budget.live, 0);
  }
  assert.equal(counts.created, 0);
  assert.equal(budget.peak, 14);
  assert.equal((await readFuseFile(core, "/a")).length, chunkBytes * 5 + 7);
});

for (const size of [chunkBytes, 8 * chunkBytes]) test(`raw prefix reads avoid staging ${size}-byte tails`, async t => {
  const bytes = new Uint8Array(size).fill(65);
  const { core, fs, context, counts, budget } = await fixture(t, bytes);
  const different = bytes.slice();
  different[size - 1] = 66;
  await writeFuseFile(core, "/b", different);
  let readBytes = 0;
  fs.read = async (...args) => {
    const result = await core.read(...args);
    readBytes += result.length;
    return result;
  };
  const decoded = decodedContext(context, { maxDecodedBytes: size * 2 }, () => "raw");
  t.after(() => decoded.fs.destroy());
  for (const name of ["/a", "/b"]) {
    const file = await openCommandFile({ fs: decoded.fs, signal: context.signal }, name, { flag: "r" });
    assert.deepEqual(await file.read(0n, 1), Uint8Array.of(65));
    await file.release();
  }
  assert.equal(readBytes, 2);
  assert.equal(counts.created, 0);
  assert.equal(counts.writes, 0);
  assert.equal(budget.live, 0);
  readBytes = 0;
  assert.deepEqual(await readFuseFile(decoded.fs, "/a"), bytes);
  assert.deepEqual(await readFuseFile(decoded.fs, "/b"), different);
  assert.equal(readBytes, 2 * size, "full reads still consume both files; rereads do not recharge the decoded budget");
  await decoded.fs.destroy();
  assert.deepEqual(await readFuseFile(core, "/a"), bytes);
  assert.deepEqual(await readFuseFile(core, "/b"), different);
});

for (const first of ["raw", "gzip", "stdin"]) test(`raw files share the whole-input budget with ${first} inputs`, async t => {
  const bytes = new TextEncoder().encode("admission");
  const { core, context, counts } = await fixture(t, bytes);
  await writeFuseFile(core, "/b", gzipSync(bytes));
  const decoded = decodedContext({ ...context, stdin: toByteSource(gzipSync(bytes)) },
    { maxDecodedBytes: bytes.length * 2 - 1 }, name => name === "/a" ? "raw" : "strict");
  t.after(() => decoded.fs.destroy());
  if (first === "stdin") {
    for await (const ignored of decoded.stdin) { /* consume the shared budget */ }
  } else {
    assert.deepEqual(await readFuseFile(decoded.fs, first === "raw" ? "/a" : "/b"), bytes);
  }
  await assert.rejects(readFuseFile(decoded.fs, first === "raw" ? "/b" : "/a"), /decompression decoded byte limit exceeded/);
  assert.equal(counts.created, first === "stdin" ? 0 : 1);
});

test("raw prefix reads preserve whole-input limits without reading source bytes", async t => {
  const { context, counts } = await fixture(t);
  const reason = new Error("input limit");
  const decoded = decodedContext({ ...context, inputBudget: { maxBytes: 8, check(size) { assert.equal(size, 9); throw reason; } } }, {}, () => "raw");
  t.after(() => decoded.fs.destroy());
  await assert.rejects(readFuseFile(decoded.fs, "/a"), error => error === reason);
  assert.equal(counts.sourceReads, 0);
  assert.equal(counts.created, 0);
});

test("decoded consumers retain independent writable scratch for comparison indexes", async t => {
  const { decoded, budget } = await fixture(t);
  const directory = await resolveFusePath(decoded.fs, "/scratch");
  try {
    assert.equal(typeof decoded.fs.createAnonymous, "function");
    const scratch = await decoded.fs.createAnonymous!(directory.ino, 0o600);
    const source = await openCommandFile({ fs: decoded.fs, signal: new AbortController().signal }, "/a", { flag: "r" });
    try {
      const bytes = new TextEncoder().encode("comparison index");
      const release = budget.reserve(bytes.length);
      try {
        assert.equal(await decoded.fs.write!(scratch.ino, scratch.fh, 0n, bytes), bytes.length);
        assert.deepEqual(await decoded.fs.read(scratch.ino, scratch.fh, 0n, bytes.length), bytes);
      } finally { release(); }
      assert.deepEqual(await source.read(0n, 9), new TextEncoder().encode("admission"));
      assert.equal(budget.live, 9);
    } finally {
      await source.release();
      await decoded.fs.release(scratch.ino, scratch.fh);
      await decoded.fs.forget(scratch.ino, 1);
    }
  } finally { await directory.forget(); }
});

test("decoded files preserve revision-guarded retained reads for diff", async t => {
  const { decoded } = await fixture(t);
  const first = await resolveFusePath(decoded.fs, "/a");
  const second = await resolveFusePath(decoded.fs, "/b");
  try {
    assert.ok(first.attr.revision);
    assert.ok(second.attr.revision);
    assert.notEqual(first.attr.revision, second.attr.revision);
    assert.equal((await decoded.fs.getattr(first.ino, undefined, { expected: first.attr.revision })).size, 9n);
    await assert.rejects(decoded.fs.getattr(first.ino, undefined, { expected: second.attr.revision }), { code: "EAGAIN" });
  } finally { await first.forget(); await second.forget(); }
});
