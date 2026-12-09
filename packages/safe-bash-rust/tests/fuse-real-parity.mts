import assert from "node:assert/strict";
import { test } from "node:test";
import * as host from "node:fs/promises";
import path from "node:path";
import { createServer } from "node:net";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { openRealFuseFileSystem } from "../../safe-fs/src/fs/real/fuse.js";
import { readFuseFile, readFuseDirectory, writeFuseFile } from "../../safe-fs/src/fs/fuse-runtime.js";
import { removeFusePath } from "../../safe-fs/src/fs/fuse-path-mutations.js";
const bytes = (text: string) => new TextEncoder().encode(text);
async function tree() {
  const parent = path.resolve("out/fuse-real-tests"); await host.mkdir(parent, { recursive: true });
  return host.mkdtemp(path.join(parent, "ts-"));
}

test("real root and files retain authority through namespace replacement", async () => {
  const directory = await tree(), root = path.join(directory, "root"); await host.mkdir(root);
  await host.writeFile(path.join(root, "file"), "original");
  const fs = await openRealFuseFileSystem(root);
  try {
    const entry = await fs.lookup(fs.root, bytes("file"));
    await host.rename(root, path.join(directory, "moved")); await host.mkdir(root); await host.writeFile(path.join(root, "file"), "replacement");
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("original"));
    await host.unlink(path.join(directory, "moved/file"));
    const fh = await fs.open(entry.ino, { access: "readwrite" }); await fs.forget(entry.ino, 1);
    assert.deepEqual(await fs.read(entry.ino, fh, 0n, 8), bytes("original"));
    assert.equal(await fs.write!(entry.ino, fh, 0n, bytes("retained")), 8);
    assert.deepEqual(await fs.append!(entry.ino, fh, bytes("!")), { count: 1, position: 9n });
    assert.deepEqual(await fs.read(entry.ino, fh, 0n, 20), bytes("retained!"));
    await fs.fsync!(entry.ino, fh, false);
    assert.equal(await host.readFile(path.join(root, "file"), "utf8"), "replacement");
    await fs.release(entry.ino, fh);
    await assert.rejects(fs.getattr(entry.ino), { code: "EBADF" });
    await fs.destroy(); await assert.rejects(fs.getattr(fs.root), { code: "EBADF" }); await fs.destroy();
  } finally { await fs.destroy(); await host.rm(directory, { recursive: true }); }
});

test("real links and byte names are retained and confined", async () => {
  const root = await tree(); await host.writeFile(path.join(root, "file"), "inside");
  await host.symlink("file", path.join(root, "link")); await host.symlink("../../outside", path.join(root, "escape"));
  const fs = await openRealFuseFileSystem(root);
  try {
    const link = await fs.lookup(fs.root, bytes("link"));
    await host.unlink(path.join(root, "link")); await host.symlink("escape", path.join(root, "link"));
    assert.deepEqual(await fs.readlink(link.ino), bytes("file"));
    await assert.rejects(fs.opendir(link.ino), { code: "ENOTDIR" });
    await assert.rejects(readFuseFile(fs, "/escape", { root: fs.root }), { code: "EACCES" });
    await host.writeFile(Buffer.concat([Buffer.from(root + "/"), Buffer.from([255])]), "raw");
    const raw = await fs.lookup(fs.root, Uint8Array.of(255)), fh = await fs.open(raw.ino);
    assert.deepEqual(await fs.read(raw.ino, fh, 0n, 3), bytes("raw"));
    await fs.release(raw.ino, fh); await fs.forget(raw.ino, 1);
    await assert.rejects(fs.open(link.ino), { code: "ELOOP" }); await fs.forget(link.ino, 1);
  } finally { await fs.destroy(); await host.rm(root, { recursive: true }); }
});

test("real directory pages retain authority and replay cookies", async () => {
  const directory = await tree(), root = path.join(directory, "root"); await host.mkdir(root);
  for (const name of ["a", "b", "c"]) await host.writeFile(path.join(root, name), "x");
  const fs = await openRealFuseFileSystem(root);
  try {
    const dh = await fs.opendir(fs.root);
    await host.rename(root, path.join(directory, "moved")); await host.mkdir(root); await host.writeFile(path.join(root, "foreign"), "x");
    const first = await fs.readdir(fs.root, dh, 0n, 1); assert.equal(first.entries.length, 1);
    const second = await fs.readdir(fs.root, dh, first.entries[0].nextOffset, 1);
    const replay = await fs.readdir(fs.root, dh, first.entries[0].nextOffset, 1);
    assert.deepEqual(second.entries[0].name, replay.entries[0].name); assert.notDeepEqual(first.entries[0].name, second.entries[0].name);
    const entries = await readFuseDirectory(fs, "/");
    assert.deepEqual(entries.map(entry => new TextDecoder().decode(entry.name)).sort(), ["a", "b", "c"]);
    assert.equal((await fs.readdir(fs.root, dh, 0n, 0)).eof, false);
    for (let index = 0; index < 300; index++) await host.writeFile(path.join(directory, `moved/extra-${index}`), "x");
    assert.equal((await fs.readdir(fs.root, dh, 0n, Number.MAX_SAFE_INTEGER)).entries.length, 256);
    await fs.releasedir(fs.root, dh); await assert.rejects(fs.readdir(fs.root, dh, 0n, 1), { code: "EBADF" });
  } finally { await fs.destroy(); await host.rm(directory, { recursive: true }); }
});

test("real handles reject foreign authority, access and cancellation", async () => {
  const root = await tree(); await host.writeFile(path.join(root, "file"), "one");
  const fs = await openRealFuseFileSystem(root), other = await openRealFuseFileSystem(root);
  try {
    const entry = await fs.lookup(fs.root, bytes("file"));
    await assert.rejects(other.getattr(entry.ino), { code: "EBADF" }); await assert.rejects(fs.forget(entry.ino, 2), { code: "EINVAL" });
    const fh = await fs.open(entry.ino);
    await assert.rejects(fs.write!(entry.ino, fh, 0n, bytes("two")), { code: "EBADF" });
    const before = (await fs.getattr(entry.ino, fh)).revision; await host.writeFile(path.join(root, "file"), "changed");
    assert.notEqual((await fs.getattr(entry.ino, fh)).revision, before);
    const cancel = new AbortController(); cancel.abort();
    await assert.rejects(fs.read(entry.ino, fh, 0n, 3, { signal: cancel.signal }), { name: "AbortError" });
    await fs.flush!(entry.ino, fh);
    await fs.release(entry.ino, fh); await assert.rejects(fs.flush!(entry.ino, fh), { code: "EBADF" });
    await fs.forget(entry.ino, 1);
  } finally { await fs.destroy(); await other.destroy(); await host.rm(root, { recursive: true }); }
});

test("real revision receipts do not recur after lookup retirement", async () => {
  const root = await tree(); await host.writeFile(path.join(root, "file"), "old");
  const fs = await openRealFuseFileSystem(root);
  try {
    const first = await fs.lookup(fs.root, bytes("file")); await fs.forget(first.ino, 1);
    await host.writeFile(path.join(root, "file"), "new");
    const second = await fs.lookup(fs.root, bytes("file")); assert.notEqual(first.attr.revision, second.attr.revision); await fs.forget(second.ino, 1);
  } finally { await fs.destroy(); await host.rm(root, { recursive: true }); }
});


test("real namespace mutations use retained parents and preserve handles", async () => {
  const root = await tree(); await host.mkdir(path.join(root, "dir"));
  const fs = await openRealFuseFileSystem(root);
  try {
    const parent = await fs.lookup(fs.root, bytes("dir"));
    await host.rename(path.join(root, "dir"), path.join(root, "moved")); await host.mkdir(path.join(root, "dir"));
    const created = await fs.create!(parent.ino, bytes("file"), { access: "readwrite", flag: "wx", mode: 0o640 });
    await fs.write!(created.ino, created.fh, 0n, bytes("abc")); assert.equal(created.creation, "created");
    await assert.rejects(fs.create!(parent.ino, bytes("file"), { flag: "wx" }), { code: "EEXIST" });
    await fs.rename!(parent.ino, bytes("file"), parent.ino, bytes("renamed"));
    const linked = await fs.link!(created.ino, parent.ino, bytes("hard")); assert.equal(linked.ino, created.ino);
    await fs.unlink!(parent.ino, bytes("renamed")); assert.deepEqual(await fs.read(created.ino, created.fh, 0n, 3), bytes("abc"));
    const stat = await fs.setattr!(created.ino, { size: 2n, mode: 0o600, mtimeNs: 1_000_000_000n }, created.fh);
    assert.equal(stat.size, 2n); assert.equal(stat.mode & 0o7777, 0o600); assert.equal(stat.mtimeNs, 1_000_000_000n);
    assert.equal(await host.readFile(path.join(root, "moved/hard"), "utf8"), "ab");
    await assert.rejects(host.stat(path.join(root, "dir/file")), { code: "ENOENT" });
    await fs.release(created.ino, created.fh); await fs.forget(created.ino, 2);
    const dir = await fs.mkdir!(parent.ino, bytes("empty"), 0o700); await fs.forget(dir.ino, 1); await fs.rmdir!(parent.ino, bytes("empty"));
    const link = await fs.symlink!(parent.ino, bytes("link"), bytes("hard")); assert.deepEqual(await fs.readlink(link.ino), bytes("hard"));
    await fs.forget(link.ino, 1); await fs.forget(parent.ino, 1);
    await removeFusePath(fs, "/moved", { recursive: true }); await assert.rejects(host.stat(path.join(root, "moved")), { code: "ENOENT" });
  } finally { await fs.destroy(); await host.rm(root, { recursive: true }); }
});

test("real create flags and anonymous files keep their inode authority", async () => {
  const root = await tree(), fs = await openRealFuseFileSystem(root);
  try {
    await writeFuseFile(fs, "/file", bytes("old"));
    const appended = await fs.create!(fs.root, bytes("file"), { flag: "a", access: "readwrite" }); assert.equal(appended.creation, "opened");
    await fs.append!(appended.ino, appended.fh, bytes("!")); await fs.release(appended.ino, appended.fh); await fs.forget(appended.ino, 1);
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("old!"));
    const truncated = await fs.create!(fs.root, bytes("file"), { flag: "w", access: "read" }); assert.equal(truncated.creation, "truncated");
    assert.equal((await fs.read(truncated.ino, truncated.fh, 0n, 3)).length, 0); await fs.release(truncated.ino, truncated.fh); await fs.forget(truncated.ino, 1);
    const anonymous = await fs.createAnonymous!(fs.root, 0o600); await fs.write!(anonymous.ino, anonymous.fh, 0n, bytes("private"));
    const linked = await fs.link!(anonymous.ino, fs.root, bytes("published")); assert.equal(linked.ino, anonymous.ino);
    assert.deepEqual(await readFuseFile(fs, "/published"), bytes("private")); await fs.release(anonymous.ino, anonymous.fh); await fs.forget(anonymous.ino, 2);
  } finally { await fs.destroy(); await host.rm(root, { recursive: true }); }
});

test("real namespace refusals happen before effects", async () => {
  const root = await tree(); await host.writeFile(path.join(root, "file"), "keep"); await host.writeFile(path.join(root, "other"), "other");
  const fs = await openRealFuseFileSystem(root);
  try {
    const entry = await fs.lookup(fs.root, bytes("file"));
    await assert.rejects(fs.unlink!(fs.root, bytes("file"), { expected: entry.attr.revision }), { code: "ENOTSUP" });
    await assert.rejects(fs.rename!(fs.root, bytes("file"), fs.root, bytes("other"), { noReplace: true }), { code: "EEXIST" });
    await assert.rejects(fs.create!(fs.root, bytes("file"), { flag: "w", ownCleanup: true }), { code: "ENOTSUP" });
    await assert.rejects(fs.setattr!(entry.ino, { size: 0n, mode: 0o10000 }), { code: "EINVAL" });
    await assert.rejects(fs.symlink!(fs.root, bytes("new"), bytes("file"), { ancestors: [{ parent: fs.root, name: bytes("file"), ino: entry.ino }] }), { code: "ENOTSUP" });
    assert.equal(await host.readFile(path.join(root, "file"), "utf8"), "keep"); assert.equal(await host.readFile(path.join(root, "other"), "utf8"), "other");
    await assert.rejects(host.stat(path.join(root, "new")), { code: "ENOENT" }); await fs.forget(entry.ino, 1);
  } finally { await fs.destroy(); await host.rm(root, { recursive: true }); }
});


test("real directory modes restore retained inodes and refuse foreign changes", async () => {
  const root = await tree(), fs = await openRealFuseFileSystem(root);
  try {
    const created = await fs.mkdir!(fs.root, bytes("dir"), 0o700, { restoreMode: 0o500 });
    await fs.forget(created.ino, 1); await host.rename(path.join(root, "dir"), path.join(root, "moved")); await host.mkdir(path.join(root, "dir"));
    assert.equal((await fs.getattr(created.ino)).mode & 0o7777, 0o700);
    await created.modeRestore!.restore(); await created.modeRestore!.restore();
    assert.equal((await host.stat(path.join(root, "moved"))).mode & 0o7777, 0o500);
    await assert.rejects(fs.getattr(created.ino), { code: "EBADF" });
    const changed = await fs.mkdir!(fs.root, bytes("changed"), 0o700, { restoreMode: 0o500 });
    await host.chmod(path.join(root, "changed"), 0o750);
    await assert.rejects(changed.modeRestore!.restore(), { code: "EAGAIN" }); await assert.rejects(changed.modeRestore!.restore(), { code: "EAGAIN" });
    assert.equal((await host.stat(path.join(root, "changed"))).mode & 0o7777, 0o750); await fs.forget(changed.ino, 1);
  } finally { await fs.destroy(); await host.rm(root, { recursive: true }); }
});

test("real destroy settles all mode restores and caches failure", async () => {
  const root = await tree(), fs = await openRealFuseFileSystem(root);
  try {
    const bad = await fs.mkdir!(fs.root, bytes("bad"), 0o700, { restoreMode: 0o500 });
    const good = await fs.mkdir!(fs.root, bytes("good"), 0o700, { restoreMode: 0o500 });
    await host.chmod(path.join(root, "bad"), 0o750);
    await assert.rejects(fs.destroy(), { code: "EAGAIN" }); await assert.rejects(fs.destroy(), { code: "EAGAIN" });
    assert.equal((await host.stat(path.join(root, "good"))).mode & 0o7777, 0o500);
    await good.modeRestore!.restore(); await assert.rejects(bad.modeRestore!.restore(), { code: "EAGAIN" });
  } finally { await fs.destroy().catch(() => {}); await host.rm(root, { recursive: true }); }
});


test("real missing procfs never reports existing entries as absent", { skip: process.env.FUSE_TEST_NO_PROC !== "1" }, async () => {
  const root = await tree(); await host.mkdir(path.join(root, "dir")); await host.writeFile(path.join(root, "dir/file"), "old");
  const fs = await openRealFuseFileSystem(root);
  try {
    const dir = await fs.lookup(fs.root, bytes("dir")), file = await fs.lookup(dir.ino, bytes("file"));
    await assert.rejects(fs.open(file.ino), { code: "ENOTSUP" });
    await assert.rejects(fs.setattr!(file.ino, { mode: 0o600 }), { code: "ENOTSUP" });
    await assert.rejects(fs.setattr!(file.ino, { mtimeNs: 0n }), { code: "ENOTSUP" });
    await assert.rejects(fs.opendir(dir.ino), { code: "ENOTSUP" }); await fs.forget(file.ino, 1); await fs.forget(dir.ino, 1);
    await assert.rejects(removeFusePath(fs, "/dir", { recursive: true, force: true }), { code: "ENOTSUP" }); assert.equal(await host.readFile(path.join(root, "dir/file"), "utf8"), "old");
  } finally { await fs.destroy(); await host.rm(root, { recursive: true }); }
});


test("real readlink requires a symlink inode", async () => {
  const root = await tree(); await host.writeFile(path.join(root, "file"), "inside");
  const fs = await openRealFuseFileSystem(root);
  try { const file = await fs.lookup(fs.root, bytes("file")); await assert.rejects(fs.readlink(file.ino), { code: "EINVAL" }); await fs.forget(file.ino, 1); }
  finally { await fs.destroy(); await host.rm(root, { recursive: true }); }
});


test("real special metadata and directory entries do not open devices", async () => {
  const root = await tree(); await promisify(execFile)("mkfifo", [path.join(root, "fifo")]);
  const socket = createServer(); await new Promise<void>((resolve, reject) => { socket.once("error", reject); socket.listen(path.relative(process.cwd(), path.join(root, "socket")), resolve); });
  const fs = await openRealFuseFileSystem(root), devices = await openRealFuseFileSystem("/dev");
  try {
    for (const [name, type] of [["fifo", "fifo"], ["socket", "socket"]]) {
      const entry = await fs.lookup(fs.root, bytes(name)); assert.equal(entry.attr.type, type);
      await assert.rejects(fs.setattr!(entry.ino, { size: 0n }), { code: "ENOTSUP" });
      await assert.rejects(fs.open(entry.ino), { code: "ENOTSUP" }); await fs.forget(entry.ino, 1);
    }
    assert.equal((await readFuseDirectory(fs, "/")).length, 2);
    await removeFusePath(fs, "/fifo"); await removeFusePath(fs, "/socket");
    const entry = await devices.lookup(devices.root, bytes("null")); assert.equal(entry.attr.type, "character");
    await assert.rejects(devices.setattr!(entry.ino, { size: 0n }), { code: "ENOTSUP" });
    await assert.rejects(devices.open(entry.ino), { code: "ENOTSUP" }); await devices.forget(entry.ino, 1);
  } finally { await fs.destroy(); await devices.destroy(); await new Promise<void>(resolve => socket.close(() => resolve())); await host.rm(root, { recursive: true }); }
});

test("real timestamps retain nanoseconds before and after unlink", async () => {
  const root = await tree();
  await host.writeFile(path.join(root, "file"), "data");
  const fs = await openRealFuseFileSystem(root);
  try {
    const entry = await fs.lookup(fs.root, bytes("file"));
    const atime = 1796789000123456789n, mtime = -876543211n;
    const changed = await fs.setattr!(entry.ino, { atimeNs: atime, mtimeNs: mtime });
    const observed = await host.stat(path.join(root, "file"), { bigint: true });
    assert.equal(observed.atimeNs, atime); assert.equal(observed.mtimeNs, mtime);
    assert.equal(changed.atimeNs, atime); assert.equal(changed.mtimeNs, mtime);
    assert.equal(changed.ctimeNs, observed.ctimeNs);
    await host.unlink(path.join(root, "file"));
    const retained = await fs.getattr(entry.ino);
    assert.equal(retained.atimeNs, atime); assert.equal(retained.mtimeNs, mtime);
    await fs.forget(entry.ino, 1);
  } finally { await fs.destroy(); await host.rm(root, { recursive: true }); }
});

test("real directory spelling follows retained roots and preserves byte names", async () => {
  const directory = await tree(), root = path.join(directory, "root"), moved = path.join(directory, "moved");
  await host.mkdir(root);
  const fs = await openRealFuseFileSystem(root);
  const name = Buffer.from([100, 105, 114, 45, 255, ...Buffer.from(" (deleted)")]);
  const child = (parent: string) => Buffer.concat([Buffer.from(parent + "/"), name]);
  try {
    await host.mkdir(child(root));
    const entry = await fs.lookup(fs.root, name);
    try {
      assert.deepEqual((await fs.getpath!(entry.ino)).bytes(), new Uint8Array(Buffer.concat([Buffer.from("/"), name])));
      await host.rename(root, moved); await host.mkdir(root);
      assert.deepEqual((await fs.getpath!(fs.root)).bytes(), bytes("/"));
      assert.deepEqual((await fs.getpath!(entry.ino)).bytes(), new Uint8Array(Buffer.concat([Buffer.from("/"), name])));
      await host.rename(child(moved), path.join(directory, "outside"));
      await assert.rejects(fs.getpath!(entry.ino), { code: "ENOENT" });
      await host.rename(path.join(directory, "outside"), path.join(moved, "renamed"));
      assert.deepEqual((await fs.getpath!(entry.ino)).bytes(), bytes("/renamed"));
      await host.rmdir(path.join(moved, "renamed")); await host.mkdir(path.join(moved, "renamed"));
      await assert.rejects(fs.getpath!(entry.ino), { code: "ENOENT" });
    } finally { await fs.forget(entry.ino, 1); }
    await assert.rejects(fs.getpath!(entry.ino), { code: "EBADF" });
    await host.writeFile(path.join(moved, "file"), "text");
    const file = await fs.lookup(fs.root, bytes("file"));
    try { await assert.rejects(fs.getpath!(file.ino), { code: "ENOTDIR" }); }
    finally { await fs.forget(file.ino, 1); }
    await fs.destroy(); await assert.rejects(fs.getpath!(fs.root), { code: "EBADF" });
  } finally { await fs.destroy(); await host.rm(directory, { recursive: true }); }
});
