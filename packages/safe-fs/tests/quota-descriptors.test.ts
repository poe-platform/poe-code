import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createQuotaFuseFileSystem, FileSystemQuotaError } from "../src/fs/quota/index.js";
import { PythonFileSystem } from "../src/python/filesystem.js";
import { openFuseFile, readFuseFile, readFuseDirectory, readlinkFusePath, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { linkFusePath, mkdirFusePath, renameFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";

const bytes = (text: string) => new TextEncoder().encode(text);

test("Python can retain read-only files through a quota view", async () => {
  const source = createMemoryFuseFileSystem();
  await writeFuseFile(source, "/input", bytes("hello"));
  const quota = createQuotaFuseFileSystem(source, { maxBytes: 5 });
  const bridge = new PythonFileSystem(quota, { cwd: "/" });
  try {
    const descriptor = await bridge.dispatch({ op: "open", args: ["/input", 0] }) as number;
    assert.equal(typeof descriptor, "number");
    await renameFusePath(source, "/input", "/moved");
    assert.deepEqual(await bridge.dispatch({ op: "read", args: [descriptor, 5, null] }), bytes("hello"));
    await assert.rejects(bridge.dispatch({ op: "write", args: [descriptor, bytes("!"), null] }), { code: "EBADF" });
  } finally { await bridge.close(); await quota.destroy(); }
});

test("quota accounts Python positioned and cursor writes without mutating on refusal", async () => {
  const source = createMemoryFuseFileSystem();
  const quota = createQuotaFuseFileSystem(source, { maxBytes: 6 });
  const bridge = new PythonFileSystem(quota, { cwd: "/" });
  const descriptor = await bridge.dispatch({ op: "open", args: ["/file", 2 | 64 | 128] }) as number;
  try {
    assert.equal(await bridge.dispatch({ op: "write", args: [descriptor, bytes("abc"), null] }), 3);
    assert.equal(await bridge.dispatch({ op: "write", args: [descriptor, bytes("z"), 5] }), 1);
    assert.equal(await bridge.dispatch({ op: "position", args: [descriptor] }), 3);
    await assert.rejects(bridge.dispatch({ op: "write", args: [descriptor, bytes("xx"), 5] }), FileSystemQuotaError);
    await assert.rejects(bridge.dispatch({ op: "ftruncate", args: [descriptor, 7] }), FileSystemQuotaError);
    assert.deepEqual(await readFuseFile(source, "/file"), Uint8Array.of(97, 98, 99, 0, 0, 122));
    await bridge.dispatch({ op: "ftruncate", args: [descriptor, 2] });
    await bridge.dispatch({ op: "write", args: [descriptor, bytes("d"), null] });
    assert.deepEqual(await readFuseFile(source, "/file"), Uint8Array.of(97, 98, 0, 100));
    assert.equal(await bridge.dispatch({ op: "write", args: [descriptor, new Uint8Array(), 99] }), 0);
    assert.equal((await statFusePath(source, "/file")).size, 4n);
  } finally { await bridge.close(); await quota.destroy(); }
});

test("concurrent quota handles and pathname writes share admission", async () => {
  const source = createMemoryFuseFileSystem();
  const quota = createQuotaFuseFileSystem(source, { maxBytes: 4 });
  const left = await openFuseFile(quota, "/left", { flag: "wx" });
  const right = await openFuseFile(quota, "/right", { flag: "wx" });
  try {
    const results = await Promise.allSettled([quota.write!(left.ino, left.fh, 0n, bytes("abc")), quota.write!(right.ino, right.fh, 0n, bytes("def")), writeFuseFile(quota, "/other", bytes("ghi"))]);
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    for (const result of results) if (result.status === "rejected") assert.ok(result.reason instanceof FileSystemQuotaError);
    const entries = await readFuseDirectory(source, "/");
    const sizes = await Promise.all(entries.map(async entry => (await statFusePath(source, "/" + new TextDecoder().decode(entry.name))).size));
    assert.equal(sizes.reduce((total, size) => total + size, 0n), 3n);
  } finally { await Promise.all([left.release(), right.release()]); await quota.destroy(); }
});

test("Python append handles use the current end and preserve cursor positions", async () => {
  const source = createMemoryFuseFileSystem();
  await writeFuseFile(source, "/file", bytes("ab"));
  const quota = createQuotaFuseFileSystem(source, { maxBytes: 5 });
  const bridge = new PythonFileSystem(quota, { cwd: "/" });
  const left = await bridge.dispatch({ op: "open", args: ["/file", 2 | 1024] }) as number;
  const right = await bridge.dispatch({ op: "open", args: ["/file", 1 | 1024] }) as number;
  try {
    await bridge.dispatch({ op: "write", args: [left, bytes("c"), null] });
    await bridge.dispatch({ op: "write", args: [right, bytes("d"), null] });
    await bridge.dispatch({ op: "write", args: [left, bytes("e"), null] });
    await assert.rejects(bridge.dispatch({ op: "write", args: [right, bytes("f"), null] }), FileSystemQuotaError);
    assert.equal(await bridge.dispatch({ op: "position", args: [left] }), 5);
    assert.deepEqual(await readFuseFile(source, "/file"), bytes("abcde"));
  } finally { await bridge.close(); await quota.destroy(); }
});

test("quota handle growth follows retained identities and charges every alias", async () => {
  const source = createMemoryFuseFileSystem();
  await writeFuseFile(source, "/file", bytes("abc"));
  const quota = createQuotaFuseFileSystem(source, { maxBytes: 9 });
  const file = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
  try {
    await renameFusePath(quota, "/file", "/moved");
    await linkFusePath(quota, "/moved", "/alias");
    await writeFuseFile(quota, "/file", bytes("x"));
    await quota.write!(file.ino, file.fh, 3n, bytes("d"));
    await assert.rejects(quota.write!(file.ino, file.fh, 4n, bytes("e")), FileSystemQuotaError);
    assert.deepEqual(await readFuseFile(source, "/file"), bytes("x"));
    assert.deepEqual(await readFuseFile(source, "/moved"), bytes("abcd"));
  } finally { await file.release(); await quota.destroy(); }
});

test("quota open preserves mounted readonly policy", async () => {
  const source = createMemoryFuseFileSystem();
  await writeFuseFile(source, "/file", bytes("abc"));
  const mounted = createMountFuseFileSystem([
    { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
    { path: "/locked", core: createReadOnlyFuseFileSystem(source), readOnly: true },
  ]);
  const quota = createQuotaFuseFileSystem(mounted, { maxBytes: 4 });
  try {
    const file = await openFuseFile(quota, "/locked/file", { flag: "r" });
    await file.release();
    await assert.rejects(openFuseFile(quota, "/locked/file", { flag: "w" }), { code: "EROFS" });
    assert.deepEqual(await readFuseFile(source, "/file"), bytes("abc"));
  } finally { await quota.destroy(); await mounted.destroy(); }
});

test("late quota acquisition closes once and preserves falsey cancellation", async () => {
  const source = createMemoryFuseFileSystem();
  await writeFuseFile(source, "/file", bytes("abc"));
  const close = vi.spyOn(source, "release"), open = source.open;
  const controller = new AbortController();
  vi.spyOn(source, "open").mockImplementation(async (...args) => { const fh = await open(...args); controller.abort(false); return fh; });
  const quota = createQuotaFuseFileSystem(source, { maxBytes: 3 });
  try {
    await assert.rejects(openFuseFile(quota, "/file", { flag: "r", signal: controller.signal }), error => error === false);
    assert.equal(close.mock.calls.length, 1);
  } finally { await quota.destroy(); }
});

test("quota write failures preserve identity and release admission for recovery", async () => {
  const source = createMemoryFuseFileSystem();
  await writeFuseFile(source, "/file", bytes("a"));
  const failure = new Error("backend unavailable");
  vi.spyOn(source, "write").mockRejectedValueOnce(failure);
  const quota = createQuotaFuseFileSystem(source, { maxBytes: 2 });
  const file = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
  try {
    await assert.rejects(quota.write!(file.ino, file.fh, 1n, bytes("b")), error => error === failure);
    await quota.write!(file.ino, file.fh, 1n, bytes("c"));
    assert.deepEqual(await readFuseFile(source, "/file"), bytes("ac"));
  } finally { await file.release(); await quota.destroy(); }
});

test("quota release does not wait for an unrelated later acquisition", async () => {
  const source = createMemoryFuseFileSystem();
  await writeFuseFile(source, "/file", bytes("a"));
  let resume!: () => void, entered!: () => void;
  const acquired = new Promise<void>(resolve => { entered = resolve; });
  const waiting = new Promise<void>(resolve => { resume = resolve; });
  const create = source.create!;
  vi.spyOn(source, "create").mockImplementation(async (...args) => {
    if (new TextDecoder().decode(args[1]) === "later") { entered(); await waiting; }
    return create(...args);
  });
  const quota = createQuotaFuseFileSystem(source, { maxBytes: 3 });
  const file = await openFuseFile(quota, "/file", { flag: "r" });
  const later = openFuseFile(quota, "/later", { flag: "wx" });
  await acquired;
  let closed = false;
  const closing = file.release().then(() => { closed = true; });
  await new Promise<void>(resolve => setImmediate(resolve));
  try { assert.equal(closed, true); }
  finally { resume(); await closing; await (await later).release(); await quota.destroy(); }
});

test("quota preserves strong unlink for Python temporary-file cleanup", async () => {
  const source = createMemoryFuseFileSystem();
  await writeFuseFile(source, "/file", bytes("abc"));
  await mkdirFusePath(source, "/directory");
  const quota = createQuotaFuseFileSystem(source, { maxBytes: 3 });
  const bridge = new PythonFileSystem(quota, { cwd: "/" });
  try {
    const file = await openFuseFile(quota, "/file", { flag: "r" });
    try {
      await bridge.dispatch({ op: "rm", args: ["/file"] });
      assert.deepEqual(await quota.read(file.ino, file.fh, 0n, 3), bytes("abc"));
    } finally { await file.release(); }
    await assert.rejects(bridge.dispatch({ op: "rm", args: ["/directory"] }), { code: "EISDIR" });
    assert.equal((await statFusePath(source, "/directory")).type, "directory");
  } finally { await bridge.close(); await quota.destroy(); }
});

test("quota exclusive creation does not follow a final mounted symlink", async () => {
  const source = createMemoryFuseFileSystem();
  await symlinkFusePath(source, "/self", "/self");
  const mounted = createMountFuseFileSystem([{ path: "/", core: source, readOnly: false }]);
  const quota = createQuotaFuseFileSystem(mounted, { maxBytes: 8 });
  try {
    await assert.rejects(openFuseFile(quota, "/self", { flag: "wx" }), { code: "EEXIST" });
    assert.equal(await readlinkFusePath(source, "/self"), "/self");
  } finally { await quota.destroy(); await mounted.destroy(); }
});
