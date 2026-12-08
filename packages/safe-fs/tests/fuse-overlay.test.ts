import assert from "node:assert/strict";
import { test } from "vitest";
import { MemoryFileSystem } from "../src/fs/memory/index.js";
import { OverlayFileSystem } from "../src/fs/overlay/index.js";
import { ReadOnlyFileSystem } from "../src/fs/readonly/index.js";
import { readFuseFile, openFuseFile } from "../src/fs/fuse-runtime.js";

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (value: Uint8Array) => new TextDecoder().decode(value);

test("overlay FUSE copies retained lower inodes for writes and preserves previously opened readers", async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await lower.mkdir("/nested");
  await lower.writeFile("/nested/file", bytes("original"));
  const overlay = new OverlayFileSystem({ lower, upper });
  const fs = overlay.fuse!;
  const reader = await openFuseFile(fs, "/nested/file", { flag: "r" });
  const writer = await openFuseFile(fs, "/nested/file", { flag: "a", access: "readwrite" });
  await fs.write!(writer.ino, writer.fh, 2n, bytes("XY"));
  assert.equal(text(await fs.read(reader.ino, reader.fh, 0n, 20)), "original");
  assert.equal(text(await fs.read(writer.ino, writer.fh, 0n, 20)), "orXYinal");
  assert.equal(text(await overlay.readFile("/nested/file")), "orXYinal");
  assert.equal(text(await lower.readFile("/nested/file")), "original");
  await reader.release(); await writer.release(); await fs.destroy();
});

test("overlay FUSE merges directories and whiteouts lower entries without mutating lower", async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await lower.writeFile("/lower", bytes("l"));
  await upper.writeFile("/upper", bytes("u"));
  const overlay = new OverlayFileSystem({ lower, upper }), fs = overlay.fuse!;
  const dh = await fs.opendir(fs.root);
  const page = await fs.readdir(fs.root, dh, 0n, 10);
  assert.deepEqual(page.entries.map(entry => text(entry.name)).sort(), ["lower", "upper"]);
  await fs.releasedir(fs.root, dh);
  await fs.unlink!(fs.root, bytes("lower"));
  await assert.rejects(readFuseFile(fs, "/lower"), { code: "ENOENT" });
  await assert.rejects(overlay.readFile("/lower"), { code: "ENOENT" });
  assert.equal(text(await lower.readFile("/lower")), "l");
  const file = await fs.create!(fs.root, bytes("lower"), { flag: "wx" });
  await fs.write!(file.ino, file.fh, 0n, bytes("new"));
  await fs.release(file.ino, file.fh); await fs.forget(file.ino, 1);
  assert.equal(text(await readFuseFile(fs, "/lower")), "new");
  await fs.destroy();
});

test("overlay copy-up reads its source even when the requested destination handle is write-only", async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await lower.writeFile("/file", bytes("before"));
  const fs = new OverlayFileSystem({ lower, upper }).fuse!;
  const created = await fs.create!(fs.root, bytes("file"), { flag: "a", access: "write" });
  await fs.append!(created.ino, created.fh, bytes("!"));
  assert.equal(text(await readFuseFile(fs, "/file")), "before!");
  await assert.rejects(fs.read(created.ino, created.fh, 0n, 1), { code: "EBADF" });
  await fs.destroy();
});

test("overlay FUSE writes remain attached after file replacement and parent rename", async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await lower.mkdir("/dir"); await lower.writeFile("/dir/file", bytes("old"));
  const overlay = new OverlayFileSystem({ lower, upper }), fs = overlay.fuse!;
  const parent = await fs.lookup(fs.root, bytes("dir"));
  const file = await fs.create!(parent.ino, bytes("file"), { flag: "a", access: "readwrite" });
  await fs.rename!(fs.root, bytes("dir"), fs.root, bytes("moved"));
  await fs.mkdir!(fs.root, bytes("dir"), 0o755);
  await fs.unlink!(parent.ino, bytes("file"));
  const replacement = await fs.create!(parent.ino, bytes("file"), { flag: "wx" });
  await fs.write!(file.ino, file.fh, 0n, bytes("held"));
  assert.equal(text(await fs.read(file.ino, file.fh, 0n, 10)), "held");
  assert.equal(text(await readFuseFile(fs, "/moved/file")), "");
  await fs.release(replacement.ino, replacement.fh);
  await fs.destroy();
});

test("overlay publication compares lower revisions at commit and preserves retained readers", async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await lower.writeFile("/file", bytes("old"));
  const fs = new OverlayFileSystem({ lower, upper }).fuse!;
  const before = await fs.lookup(fs.root, bytes("file"));
  const reader = await fs.open(before.ino);
  await assert.rejects(fs.publish!(fs.root, bytes("file"), (async function* () {
    yield bytes("replacement");
    await lower.writeFile("/file", bytes("raced"));
  })(), { expected: before.attr.revision! }), { code: "EAGAIN" });
  await assert.rejects(upper.readFile("/file"), { code: "ENOENT" });
  const current = await fs.lookup(fs.root, bytes("file"));
  const published = await fs.publish!(fs.root, bytes("file"), (async function* () { yield bytes("new"); })(), { expected: current.attr.revision! });
  assert.equal(text(await readFuseFile(fs, "/file")), "new");
  assert.equal(text(await fs.read(before.ino, reader, 0n, 20)), "raced");
  assert.notEqual(published.ino, before.ino);
  await fs.destroy();
});

test("overlay copy-up from a readonly lower preserves metadata and allows upper writes", async () => {
  const storage = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await storage.mkdir("/dir"); await storage.writeFile("/dir/file", bytes("old"));
  await storage.utimes("/dir/file", 123, 456);
  await storage.utimes("/dir", 234, 567);
  const fs = new OverlayFileSystem({ lower: new ReadOnlyFileSystem(storage), upper }).fuse!;
  const entry = await fs.lookup(fs.root, bytes("dir"));
  const file = await fs.lookup(entry.ino, bytes("file"));
  const reader = await fs.open(file.ino);
  const writer = await fs.open(file.ino, { access: "write" });
  assert.equal((await fs.getattr(file.ino)).mtimeNs, 456_000_000n);
  await fs.setattr!(file.ino, { mode: 0o600 }, reader);
  assert.equal((await storage.stat("/dir/file")).mode & 0o777, 0o666);
  await fs.write!(file.ino, writer, 0n, bytes("new"));
  assert.equal(text(await storage.readFile("/dir/file")), "old");
  await fs.destroy();
});

test("overlay publishes conditionally over a readonly lower and validates ancestor bindings at commit", async () => {
  const storage = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await storage.mkdir("/dir"); await storage.writeFile("/dir/file", bytes("old"));
  const fs = new OverlayFileSystem({ lower: new ReadOnlyFileSystem(storage), upper }).fuse!;
  const dir = await fs.lookup(fs.root, bytes("dir")), file = await fs.lookup(dir.ino, bytes("file"));
  await assert.rejects(fs.publish!(dir.ino, bytes("file"), (async function* () {
    yield bytes("new");
    await storage.rename("/dir", "/old"); await storage.mkdir("/dir");
  })(), { expected: file.attr.revision!, ancestors: [{ parent: fs.root, name: bytes("dir"), ino: dir.ino }] }), { code: "EAGAIN" });
  await fs.destroy();
  const next = new OverlayFileSystem({ lower: new ReadOnlyFileSystem(storage), upper: new MemoryFileSystem() }).fuse!;
  const old = await next.lookup(next.root, bytes("old")), target = await next.lookup(old.ino, bytes("file"));
  await next.publish!(old.ino, bytes("file"), (async function* () { yield bytes("done"); })(), { expected: target.attr.revision! });
  assert.equal(text(await readFuseFile(next, "/old/file")), "done");
  await next.destroy();
});

test("overlay publication rejects identity preservation before acquiring the source and supports conditional symlinks", async () => {
  const fs = new OverlayFileSystem({ lower: new MemoryFileSystem(), upper: new MemoryFileSystem() }).fuse!;
  let started = false;
  await assert.rejects(fs.publish!(fs.root, bytes("file"), (async function* () { started = true; yield bytes("no"); })(), { expected: null, preserveIdentity: true }), { code: "ENOTSUP" });
  assert.equal(started, false);
  const first = await fs.publishSymlink!(fs.root, bytes("link"), bytes("one"), { expected: null });
  await fs.publishSymlink!(fs.root, bytes("link"), bytes("two"), { expected: first.attr.revision! });
  assert.equal(text(await fs.readlink(first.ino)), "one");
  const current = await fs.lookup(fs.root, bytes("link"));
  assert.equal(text(await fs.readlink(current.ino)), "two");
  await fs.destroy();
});

test("overlay creation cleanup owns its directory beyond the borrowed view lifetime", async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  const overlay = new OverlayFileSystem({ lower, upper }), fs = overlay.fuse!;
  const dir = await fs.mkdir!(fs.root, bytes("scratch"), 0o700, { ownCleanup: true });
  assert.ok(dir.cleanup);
  const file = await fs.create!(dir.ino, bytes("file"), { flag: "wx" });
  await fs.write!(file.ino, file.fh, 0n, bytes("temporary"));
  await fs.checkTreeCleanup!(dir.cleanup, dir.ino);
  await fs.destroy();
  await dir.cleanup.remove();
  await dir.cleanup.remove();
  await assert.rejects(upper.stat("/scratch"), { code: "ENOENT" });
  await assert.rejects(overlay.stat("/scratch"), { code: "ENOENT" });
});

test("overlay cleanup follows retained parents but refuses replacement directories", async () => {
  const upper = new MemoryFileSystem(), fs = new OverlayFileSystem({ lower: new MemoryFileSystem(), upper }).fuse!;
  const parent = await fs.mkdir!(fs.root, bytes("parent"), 0o700);
  const dir = await fs.mkdir!(parent.ino, bytes("scratch"), 0o700, { ownCleanup: true });
  await fs.rename!(fs.root, bytes("parent"), fs.root, bytes("moved"));
  await dir.cleanup!.remove();
  await assert.rejects(upper.stat("/moved/scratch"), { code: "ENOENT" });
  const next = await fs.mkdir!(parent.ino, bytes("scratch"), 0o700, { ownCleanup: true });
  await fs.rename!(parent.ino, bytes("scratch"), parent.ino, bytes("old"));
  await fs.mkdir!(parent.ino, bytes("scratch"), 0o700);
  await assert.rejects(next.cleanup!.remove(), { code: "EAGAIN" });
  assert.equal((await upper.stat("/moved/scratch")).type, "directory");
  await fs.destroy();
});

test("overlay revisions stay stable and upper in-place publication updates retained readers", async () => {
  const upper = new MemoryFileSystem(); await upper.writeFile("/file", bytes("old"));
  const fs = new OverlayFileSystem({ lower: new MemoryFileSystem(), upper }).fuse!;
  const file = await fs.lookup(fs.root, bytes("file")), reader = await fs.open(file.ino);
  assert.equal((await fs.getattr(file.ino)).revision, file.attr.revision);
  const next = await fs.publish!(fs.root, bytes("file"), (async function* () { yield bytes("new"); })(), { expected: file.attr.revision!, preserveIdentity: true });
  assert.equal(next.ino, file.ino);
  assert.equal(text(await fs.read(file.ino, reader, 0n, 3)), "new");
  assert.equal((await fs.getattr(file.ino)).revision, next.attr.revision);
  await fs.destroy();
});

test("overlay refuses unsupported cleanup and guarded create before copy-up or producer acquisition", async () => {
  const lower = new MemoryFileSystem(), upper = new MemoryFileSystem();
  await lower.writeFile("/file", bytes("original"));
  const fs = new OverlayFileSystem({ lower, upper }).fuse!;
  await assert.rejects(fs.create!(fs.root, bytes("file"), { flag: "w", ownCleanup: true }), { code: "ENOTSUP" });
  await assert.rejects(fs.create!(fs.root, bytes("file"), { flag: "w", expected: null }), { code: "ENOTSUP" });
  let acquired = false;
  await assert.rejects(fs.publish!(fs.root, bytes("new"), { async *[Symbol.asyncIterator]() { acquired = true; yield bytes("data"); } },
    { expected: null, ownCleanup: true }), { code: "ENOTSUP" });
  assert.equal(acquired, false);
  assert.deepEqual(await upper.readdir("/"), []);
  assert.equal(text(await readFuseFile(fs, "/file")), "original");
  await fs.destroy();
});
