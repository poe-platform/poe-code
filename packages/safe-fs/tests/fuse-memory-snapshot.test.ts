import assert from "node:assert/strict";
import { test } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import { readFuseFile, readFuseFileStream, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { removeFusePath } from "../src/fs/fuse-path-mutations.js";
import { createTrackedMemoryFuseFileSystem as createMemoryFuseFileSystem, memoryUsage } from "./helpers/memory-ledger.js";

const bytes = (value: string) => new TextEncoder().encode(value);
const text = (value: Uint8Array) => new TextDecoder().decode(value);

for (const mutation of ["overwrite", "append"] as const) test(`memory stream snapshots survive ${mutation} without aliasing chunks`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", bytes("abcdef"));
  const stream = readFuseFileStream(fs, "/file", { chunkSize: 2 });
  try {
    const first = await stream.next();
    assert.equal(text(first.value!), "ab");
    first.value!.fill(0);
    await writeFuseFile(fs, "/file", bytes("new"), { flag: mutation === "append" ? "a" : "w" });
    assert.equal(text((await stream.next()).value!), "cd");
    assert.equal(text((await stream.next()).value!), "ef");
    assert.equal((await stream.next()).done, true);
    assert.equal(text(await readFuseFile(fs, "/file")), mutation === "append" ? "abcdefnew" : "new");
  } finally { await stream.return(undefined); await fs.destroy(); }
});

test("explicit snapshots freeze contents and metadata while ordinary handles stay live", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", bytes("abcdef"));
  const entry = await fs.lookup(fs.root, bytes("file"));
  const live = await fs.open(entry.ino, { access: "readwrite" });
  const snapshot = await fs.openSnapshot!(entry.ino);
  try {
    const captured = await fs.getattr(entry.ino, snapshot);
    await fs.write!(entry.ino, live, 2n, bytes("ZZ"));
    await fs.append!(entry.ino, live, bytes("gh"));
    assert.equal(text(await fs.read(entry.ino, snapshot, 0n, 20)), "abcdef");
    assert.equal(text(await fs.read(entry.ino, live, 0n, 20)), "abZZefgh");
    assert.equal(await fs.seekEnd!(entry.ino, snapshot), 6n);
    assert.deepEqual(await fs.getattr(entry.ino, snapshot), captured);
    assert.notEqual((await fs.getattr(entry.ino, live)).revision, captured.revision);
    await assert.rejects(fs.write!(entry.ino, snapshot, 0n, bytes("x")), { code: "EBADF" });
    await fs.setattr!(entry.ino, { size: 1n }, live);
    await removeFusePath(fs, "/file");
    assert.equal(text(await fs.read(entry.ino, snapshot, 0n, 20)), "abcdef");
  } finally {
    await fs.release(entry.ino, snapshot);
    await fs.release(entry.ino, live);
    await fs.forget(entry.ino, 1);
    await fs.destroy();
  }
});

test("snapshot allocations are charged only when copied and released with the handle", async () => {
  const fs = createMemoryFuseFileSystem();
  const empty = memoryUsage(fs);
  await writeFuseFile(fs, "/file", new Uint8Array(64).fill(7));
  const entry = await fs.lookup(fs.root, bytes("file"));
  const live = await fs.open(entry.ino, { access: "write" });
  const before = memoryUsage(fs);
  const snapshot = await fs.openSnapshot!(entry.ino);
  assert.equal(memoryUsage(fs)[0], before[0]);
  await fs.write!(entry.ino, live, 1n, Uint8Array.of(9));
  assert.equal(memoryUsage(fs)[0], before[0] + 64);
  await fs.release(entry.ino, snapshot);
  assert.equal(memoryUsage(fs)[0], before[0]);
  await fs.release(entry.ino, live);
  await fs.forget(entry.ino, 1);
  await removeFusePath(fs, "/file");
  assert.deepEqual(memoryUsage(fs), empty);
  await fs.destroy();
});

test("snapshot copy admission preserves data when retained-byte quota is exhausted", async () => {
  const fs = createMemoryFuseFileSystem({ maxRetainedBytes: 400 });
  await writeFuseFile(fs, "/file", new Uint8Array(256).fill(7));
  const entry = await fs.lookup(fs.root, bytes("file"));
  const live = await fs.open(entry.ino, { access: "write" });
  const snapshot = await fs.openSnapshot!(entry.ino);
  const before = memoryUsage(fs);
  try {
    await assert.rejects(fs.write!(entry.ino, live, 1n, Uint8Array.of(9)), { code: "ENOSPC" });
    assert.deepEqual(memoryUsage(fs), before);
    assert.deepEqual(await fs.read(entry.ino, snapshot, 0n, 256), new Uint8Array(256).fill(7));
    await fs.release(entry.ino, snapshot);
    await fs.write!(entry.ino, live, 1n, Uint8Array.of(9));
  } finally {
    await fs.release(entry.ino, live);
    await fs.forget(entry.ino, 1);
    await fs.destroy();
  }
});

test("stream acquisition retires a snapshot returned during cancellation", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", bytes("content"));
  const before = memoryUsage(fs), controller = new AbortController();
  const reason = new Error("cancelled snapshot");
  const open = fs.openSnapshot!;
  fs.openSnapshot = async (...args) => {
    const fh = await open(...args);
    controller.abort(reason);
    return fh;
  };
  await assert.rejects(readFuseFileStream(fs, "/file", { signal: controller.signal }).next(), error => error === reason);
  assert.deepEqual(memoryUsage(fs), before);
  await fs.destroy();
});

test("stream snapshot negotiation falls back only on unsupported without acquired effects", async () => {
  const fs = createMemoryFuseFileSystem();
  delete fs.readAll;
  await writeFuseFile(fs, "/file", bytes("content"));
  const open = fs.open;
  let opens = 0;
  fs.open = (...args) => { opens++; return open(...args); };
  fs.openSnapshot = async () => { throw new FsError("ENOTSUP"); };
  assert.equal(text(await readFuseFile(fs, "/file")), "content");
  assert.equal(opens, 1);
  const failure = new Error("snapshot failed");
  fs.openSnapshot = async () => { throw failure; };
  await assert.rejects(readFuseFileStream(fs, "/file").next(), error => error === failure);
  assert.equal(opens, 1);
  await fs.destroy();
});

test("failed snapshot admission and pre-aborted acquisition retain no extra resources", async () => {
  const fs = createMemoryFuseFileSystem({ maxMetadataUnits: 4 });
  await writeFuseFile(fs, "/file", bytes("content"));
  const entry = await fs.lookup(fs.root, bytes("file"));
  const first = await fs.openSnapshot!(entry.ino);
  const before = memoryUsage(fs);
  await assert.rejects(fs.openSnapshot!(entry.ino), { code: "ENOSPC" });
  const reason = new Error("before snapshot");
  await assert.rejects(fs.openSnapshot!(entry.ino, { signal: AbortSignal.abort(reason) }), error => error === reason);
  await assert.rejects(fs.openSnapshot!(fs.root), { code: "ENOTSUP" });
  assert.deepEqual(memoryUsage(fs), before);
  await fs.release(entry.ino, first);
  const next = await fs.openSnapshot!(entry.ino);
  await fs.release(entry.ino, next);
  await fs.forget(entry.ino, 1);
  await fs.destroy();
});

test("destroy releases outstanding snapshots of unlinked files", async () => {
  const fs = createMemoryFuseFileSystem();
  const before = memoryUsage(fs);
  await writeFuseFile(fs, "/file", bytes("content"));
  const entry = await fs.lookup(fs.root, bytes("file"));
  await fs.openSnapshot!(entry.ino);
  await fs.forget(entry.ino, 1);
  await removeFusePath(fs, "/file");
  assert.ok(memoryUsage(fs)[0] > before[0]);
  await fs.destroy();
  assert.deepEqual(memoryUsage(fs), before);
});
