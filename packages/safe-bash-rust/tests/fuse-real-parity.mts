import assert from "node:assert/strict";
import { test } from "node:test";
import * as host from "node:fs/promises";
import path from "node:path";
import { openRealFuseFileSystem } from "../../safe-fs/src/fs/real/fuse.js";
import { readFuseFile, readFuseDirectory } from "../../safe-fs/src/fs/fuse-runtime.js";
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
