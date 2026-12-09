import { mkdirFusePath, writeFuseFile } from "../src/runtime-core.js";
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import type { FuseDirectoryHandle, FuseFileSystem } from "../src/contracts/fuse.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
const bytes = (value: string) => new TextEncoder().encode(value);
const text = (value: Uint8Array) => new TextDecoder().decode(value);
const code = (expected: string) => (error: unknown) => (error as { code?: string })?.code === expected;
const source = (path: string, core: FuseFileSystem) => ({ path, core, readOnly: false });

test("mounted publication admission follows the available native publication method", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/dir");
  const delegate = { ...backing };
  delete delegate.publish;
  const core = createMountFuseFileSystem([source("/", delegate)]);
  try {
    assert.equal((await core.getattr(core.root)).atomicPublication, false);
    const directory = await core.lookup(core.root, bytes("dir"));
    assert.equal(directory.attr.atomicPublication, false);
    assert.equal((await core.getattr(directory.ino)).atomicPublication, false);
    await core.forget(directory.ino, 1);
  } finally { await core.destroy(); await backing.destroy(); }
});

function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
function listing(total = 96) {
  const base = createMemoryFuseFileSystem(), high = 0x8000000000000000n;
  const calls: { offset: bigint; maximum: number }[] = [], state: { failure?: Error } = {};
  const core: FuseFileSystem = { ...base, readdir: async (_ino, _dh, offset, maximum) => {
    calls.push({ offset, maximum });
    if (state.failure) throw state.failure;
    if (offset !== 0n && (offset < high || offset > high + BigInt(total))) throw Object.assign(new Error("invalid raw cookie"), { code: "EINVAL" });
    if (maximum === 0) return { entries: [], eof: false };
    const start = offset === 0n ? 0 : Number(offset - high), end = Math.min(total, start + maximum);
    return { entries: Array.from({ length: end - start }, (_, index) => ({ name: bytes(`n${start + index}`), type: "file", nextOffset: high + BigInt(start + index + 1) })), eof: end === total };
  } };
  return { core, calls, high, state };
}

test("zero-entry reads validate exact raw cookies without consuming or issuing offsets", async () => {
  const backing = listing(), core = createMountFuseFileSystem([source("/", backing.core)]), dh = await core.opendir(core.root);
  try {
    assert.deepEqual(await core.readdir(core.root, dh, 0n, 0), { entries: [], eof: false });
    assert.deepEqual(backing.calls, [{ offset: 0n, maximum: 0 }]);
    await assert.rejects(core.readdir(core.root, dh, 1n, 0), code("EINVAL"));
    const first = await core.readdir(core.root, dh, 0n, 1); assert.equal(first.entries[0]!.nextOffset, 1n);
    backing.calls.length = 0;
    for (let index = 0; index < 5; index++) assert.deepEqual(await core.readdir(core.root, dh, 1n, 0), { entries: [], eof: false });
    assert.deepEqual(backing.calls, Array.from({ length: 5 }, () => ({ offset: backing.high + 1n, maximum: 0 })));
    const second = await core.readdir(core.root, dh, 1n, 1);
    assert.equal(text(second.entries[0]!.name), "n1"); assert.equal(second.entries[0]!.nextOffset, 2n);
    await assert.rejects(core.readdir(core.root, dh, 3n, 0), code("EINVAL"));
  } finally { await core.destroy(); }
});

test("validation of evicted ordinal cookies probes zero without replay or disturbing sequential state", async () => {
  const backing = listing(), core = createMountFuseFileSystem([source("/", backing.core)]), dh = await core.opendir(core.root);
  try {
    let offset = 0n;
    for (let index = 0; index < 96; index++) offset = (await core.readdir(core.root, dh, offset, 1)).entries[0]!.nextOffset;
    backing.calls.length = 0;
    for (const old of [1n, 7n, 19n, 31n]) assert.deepEqual(await core.readdir(core.root, dh, old, 0), { entries: [], eof: false });
    assert.deepEqual(backing.calls, Array.from({ length: 4 }, () => ({ offset: 0n, maximum: 0 })));
    backing.calls.length = 0;
    assert.deepEqual(await core.readdir(core.root, dh, offset, 1), { entries: [], eof: true });
    assert.deepEqual(backing.calls, [{ offset: backing.high + 96n, maximum: 1 }]);
    assert.deepEqual(await core.readdir(core.root, dh, offset, 0), { entries: [], eof: false });
  } finally { await core.destroy(); }
});

test("synthetic-only pages use zero-entry backing authority checks and preserve revocation", async () => {
  const backing = listing(), core = createMountFuseFileSystem([source("/", backing.core), source("/mounted", createMemoryFuseFileSystem())]);
  const dh = await core.opendir(core.root);
  try {
    assert.deepEqual(await core.readdir(core.root, dh, 0n, 0), { entries: [], eof: false });
    assert.deepEqual(backing.calls, [{ offset: 0n, maximum: 0 }]); backing.calls.length = 0;
    const first = await core.readdir(core.root, dh, 0n, 1); assert.equal(text(first.entries[0]!.name), "mounted");
    assert.deepEqual(backing.calls, [{ offset: 0n, maximum: 0 }]);
    const denied = Object.assign(new Error("grant revoked"), { code: "EACCES" }); backing.state.failure = denied;
    await core.access(core.root, 4); assert.equal((await core.getattr(core.root)).type, "directory");
    await assert.rejects(core.readdir(core.root, dh, 0n, 0), error => error === denied);
    await assert.rejects(core.readdir(core.root, dh, 1n, 0), error => error === denied);
    await assert.rejects(core.readdir(core.root, dh, 0n, 1), error => error === denied);
  } finally { await core.destroy(); }
});

test("purely synthetic directories validate their handle and issued ordinals without backing reads", async () => {
  const backing = listing(), core = createMountFuseFileSystem([source("/", backing.core), source("/missing/inner", createMemoryFuseFileSystem())]);
  try {
    const entry = await core.lookup(core.root, bytes("missing")), dh = await core.opendir(entry.ino);
    assert.deepEqual(await core.readdir(entry.ino, dh, 0n, 0), { entries: [], eof: false });
    const first = await core.readdir(entry.ino, dh, 0n, 1); assert.equal(text(first.entries[0]!.name), "inner");
    assert.deepEqual(await core.readdir(entry.ino, dh, 1n, 0), { entries: [], eof: false }); assert.deepEqual(backing.calls, []);
    await assert.rejects(core.readdir(entry.ino, dh, 2n, 0), code("EINVAL"));
    await assert.rejects(core.readdir(core.root, dh, 0n, 0), code("EBADF"));
  } finally { await core.destroy(); }
});

test("zero-entry validation does not reset raw-cookie cycle detection", async () => {
  const base = createMemoryFuseFileSystem(); let reads = 0;
  const backing: FuseFileSystem = { ...base, readdir: async (_ino, _dh, offset, maximum) => {
    if (!maximum) return { entries: [], eof: false };
    reads++;
    return { entries: [{ name: bytes("item"), type: "file", nextOffset: offset === 1n ? 2n : 1n }], eof: false };
  } };
  const core = createMountFuseFileSystem([source("/", backing)]), dh = await core.opendir(core.root);
  try {
    let offset = (await core.readdir(core.root, dh, 0n, 1)).entries[0]!.nextOffset;
    for (let index = 0; index < 5; index++) await core.readdir(core.root, dh, offset, 0);
    offset = (await core.readdir(core.root, dh, offset, 1)).entries[0]!.nextOffset;
    await core.readdir(core.root, dh, offset, 0);
    await assert.rejects(core.readdir(core.root, dh, offset, 1), code("EIO")); assert.equal(reads, 3);
  } finally { await core.destroy(); }
});

test("malformed validation pages reject and backing failures keep their exact reason", async () => {
  const base = createMemoryFuseFileSystem();
  for (const page of [null, { entries: [], eof: true }, { entries: [{ name: bytes("invalid"), type: "file", nextOffset: 1n }], eof: false }, { entries: {}, eof: false }]) {
    const core = createMountFuseFileSystem([source("/", { ...base, readdir: async () => page as never })]), dh = await core.opendir(core.root);
    await assert.rejects(core.readdir(core.root, dh, 0n, 0), code("EIO")); await core.destroy();
  }
  for (const errno of ["EACCES", "EAGAIN", "EBADF"]) {
    const reason = Object.assign(new Error(errno), { code: errno });
    const core = createMountFuseFileSystem([source("/", { ...base, readdir: async () => { throw reason; } })]), dh = await core.opendir(core.root);
    await assert.rejects(core.readdir(core.root, dh, 0n, 0), error => error === reason); await core.destroy();
  }
});

test("invalid validation cookies, foreign handles and early cancellation do not reach the backing", async () => {
  const backing = listing(), core = createMountFuseFileSystem([source("/", backing.core)]), dh = await core.opendir(core.root);
  try {
    for (const offset of [-1n, 1n, 0x10000000000000000n]) await assert.rejects(core.readdir(core.root, dh, offset, 0), code("EINVAL"));
    await assert.rejects(core.readdir(core.root, {} as FuseDirectoryHandle, 0n, 0), code("EBADF"));
    const controller = new AbortController(), reason = new Error("cancelled"); controller.abort(reason);
    await assert.rejects(core.readdir(core.root, dh, 0n, 0, { signal: controller.signal }), error => error === reason);
    assert.deepEqual(backing.calls, []);
  } finally { await core.destroy(); }
});

test("release drains admitted validation and late cancellation preserves cleanup ownership", async () => {
  const base = createMemoryFuseFileSystem(), started = deferred(), finish = deferred(), controller = new AbortController(), reason = new Error("late abort");
  let released = 0;
  const backing: FuseFileSystem = { ...base,
    readdir: async () => { started.resolve(); await finish.promise; controller.abort(reason); return { entries: [], eof: false }; },
    releasedir: async (...args) => { released++; await base.releasedir(...args); },
  };
  const core = createMountFuseFileSystem([source("/", backing)]), dh = await core.opendir(core.root);
  const validating = core.readdir(core.root, dh, 0n, 0, { signal: controller.signal }); await started.promise;
  const rejected = assert.rejects(validating, error => error === reason), closing = core.releasedir(core.root, dh);
  await assert.rejects(core.readdir(core.root, dh, 0n, 0), code("EBADF")); assert.equal(released, 0);
  finish.resolve(); await rejected; await closing; await core.destroy(); assert.equal(released, 1);
});

test("validation forwards Memory generation invalidation at both rewind and issued offsets", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/first", bytes("value"));
  const core = createMountFuseFileSystem([source("/", fs)]), dh = await core.opendir(core.root);
  try {
    const first = await core.readdir(core.root, dh, 0n, 1), offset = first.entries[0]!.nextOffset;
    assert.deepEqual(await core.readdir(core.root, dh, offset, 0), { entries: [], eof: false });
    await writeFuseFile(fs, "/second", bytes("new"));
    await assert.rejects(core.readdir(core.root, dh, 0n, 0), code("EAGAIN"));
    await assert.rejects(core.readdir(core.root, dh, offset, 0), code("EAGAIN"));
  } finally { await core.destroy(); }
});

test("purely virtual validation does not acquire unrelated lower-root read authority", async () => {
  const base = createMemoryFuseFileSystem(), denied = Object.assign(new Error("root read denied"), { code: "EACCES" }); let admissions = 0;
  const backing = { ...base, opendir: async () => { admissions++; throw denied; } };
  const core = createMountFuseFileSystem([source("/", backing), source("/virtual/child", createMemoryFuseFileSystem())]);
  try {
    await assert.rejects(core.opendir(core.root), error => error === denied);
    const parent = await core.lookup(core.root, bytes("virtual")), dh = await core.opendir(parent.ino);
    assert.deepEqual(await core.readdir(parent.ino, dh, 0n, 0), { entries: [], eof: false });
    assert.equal(text((await core.readdir(parent.ino, dh, 0n, 1)).entries[0]!.name), "child");
    assert.deepEqual(await core.readdir(parent.ino, dh, 1n, 0), { entries: [], eof: false });
    assert.equal(admissions, 1);
  } finally { await core.destroy(); }
});
