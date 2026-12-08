import assert from "node:assert/strict";
import { test } from "vitest";
import { MemoryFileSystem, tryOpenMemoryRedirectHandleSync } from "../src/fs/memory/index.js";
import { resolveFusePath } from "../src/fs/fuse-runtime.js";
import type { FuseFileSystem } from "../src/contracts/fuse.js";

type DirectoryCore = FuseFileSystem;
const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(value);
const code = (expected: string) => (error: unknown) => (error as { code?: string })?.code === expected;
const usage = (fs: MemoryFileSystem) => {
  const ledger = Reflect.get(fs, "ledger");
  return [ledger.retainedBytes, ledger.metadataUnits];
};
async function fixture(names = ["a", "b", "c"]) {
  const fs = new MemoryFileSystem();
  await fs.mkdir("/parent");
  await fs.mkdir("/parent/dir");
  for (const name of names) await fs.writeFile(`/parent/dir/${name}`, encode(name));
  const core = fs.fuse! as DirectoryCore;
  for (const method of ["opendir", "readdir", "releasedir"] as const) assert.equal(typeof core[method], "function", `missing native ${method}`);
  const entry = await resolveFusePath(core, "/parent/dir");
  return { fs, core, entry };
}

test("pages are bounded, names are owned, cookies seek without shared cursor", async () => {
  const { core, entry } = await fixture();
  try {
    const first = await core.opendir(entry.ino), second = await core.opendir(entry.ino);
    const page = await core.readdir(entry.ino, first, 0n, 2);
    assert.equal(page.entries.length, 2); assert.equal(page.eof, false);
    assert.deepEqual(page.entries.map(value => value.type), ["file", "file"]);
    const name = decode(page.entries[0]!.name), cookie = page.entries[0]!.nextOffset;
    page.entries[0]!.name.fill(120);
    assert.equal(decode((await core.readdir(entry.ino, second, 0n, 1)).entries[0]!.name), name);
    const replay = await core.readdir(entry.ino, first, cookie, 1);
    assert.equal(decode(replay.entries[0]!.name), decode(page.entries[1]!.name));
    const tail = await core.readdir(entry.ino, first, page.entries[1]!.nextOffset, 2);
    assert.equal(tail.entries.length, 1); assert.equal(tail.eof, true);
    assert.deepEqual(await core.readdir(entry.ino, first, tail.entries[0]!.nextOffset, 2), { entries: [], eof: true });
    assert.equal(decode((await core.readdir(entry.ino, first, 0n, 1)).entries[0]!.name), name);
    await core.releasedir(entry.ino, first); await core.releasedir(entry.ino, second);
  } finally { await core.destroy(); }
});

test("directory pins outlive lookup refs and stale or mismatched handles reject", async () => {
  const { fs, core, entry } = await fixture([]);
  try {
    const dh = await core.opendir(entry.ino);
    await entry.forget();
    await fs.rmdir("/parent/dir");
    assert.equal((await core.getattr(entry.ino)).nlink, 0n);
    assert.deepEqual(await core.readdir(entry.ino, dh, 0n, 1), { entries: [], eof: true });
    await assert.rejects(core.readdir(core.root, dh, 0n, 1), code("EBADF"));
    await core.releasedir(entry.ino, dh);
    await assert.rejects(core.getattr(entry.ino), code("EBADF"));
    await assert.rejects(core.releasedir(entry.ino, dh), code("EBADF"));
  } finally { await core.destroy(); }
});

test("rename of retained directory and ancestor leaves its cookies usable", async () => {
  const { fs, core, entry } = await fixture();
  try {
    const dh = await core.opendir(entry.ino);
    const first = await core.readdir(entry.ino, dh, 0n, 1);
    await fs.rename("/parent/dir", "/parent/moved");
    await fs.rename("/parent", "/renamed");
    await fs.mkdir("/parent"); await fs.mkdir("/parent/dir");
    await fs.writeFile("/parent/dir/replacement", encode("wrong"));
    const rest = await core.readdir(entry.ino, dh, first.entries[0]!.nextOffset, 10);
    assert.deepEqual(rest.entries.map(value => decode(value.name)), ["b", "c"]);
    assert.equal(rest.eof, true);
  } finally { await core.destroy(); }
});

test("namespace mutation and slot compaction invalidate the whole handle including rewind", async () => {
  const { fs, core, entry } = await fixture(Array.from({ length: 16 }, (_, i) => `f${i}`));
  try {
    const dh = await core.opendir(entry.ino);
    const page = await core.readdir(entry.ino, dh, 0n, 1);
    for (let i = 0; i < 15; i++) await fs.unlink(`/parent/dir/f${i}`);
    for (let i = 16; i < 40; i++) await fs.writeFile(`/parent/dir/f${i}`, encode("new"));
    await assert.rejects(core.readdir(entry.ino, dh, page.entries[0]!.nextOffset, 2), code("EAGAIN"));
    await assert.rejects(core.readdir(entry.ino, dh, 0n, 2), code("EAGAIN"));
    await core.releasedir(entry.ino, dh);
    const fresh = await core.opendir(entry.ino);
    assert.equal((await core.readdir(entry.ino, fresh, 0n, 2)).entries.length, 2);
  } finally { await core.destroy(); }
});

test("read authority is acquired at opendir and lookup still requires search", async () => {
  const { fs, core, entry } = await fixture();
  try {
    await fs.chmod("/parent/dir", 0o444);
    const dh = await core.opendir(entry.ino);
    await assert.rejects(core.lookup(entry.ino, encode("a")), code("EACCES"));
    await fs.chmod("/parent/dir", 0);
    await assert.rejects(core.opendir(entry.ino), code("EACCES"));
    assert.equal((await core.readdir(entry.ino, dh, 0n, 1)).entries.length, 1);
  } finally { await core.destroy(); }
});

test("plain enumeration acquires no child lookup references", async () => {
  const { fs, core, entry } = await fixture();
  const dh = await core.opendir(entry.ino);
  await core.readdir(entry.ino, dh, 0n, 10);
  await core.releasedir(entry.ino, dh); await entry.forget();
  await fs.rm("/parent", { recursive: true });
  assert.deepEqual(usage(fs), [0, 1]);
  await core.destroy();
});

test("UTF8 names roundtrip exactly without normalization; invalid bytes are refused", async () => {
  const names = ["é", "e\u0301", "\ufeffname", "🙂"];
  const { core, entry } = await fixture(names);
  try {
    const dh = await core.opendir(entry.ino);
    const page = await core.readdir(entry.ino, dh, 0n, 10);
    assert.deepEqual(page.entries.map(value => decode(value.name)), names);
    for (const result of page.entries) {
      const lookedUp = await core.lookup(entry.ino, result.name);
      assert.equal(lookedUp.attr.type, result.type); await core.forget(lookedUp.ino, 1);
    }
    await assert.rejects(core.lookup(entry.ino, Uint8Array.of(255)), code("ENOTSUP"));
    for (const name of [".", "..", "", "a/b", "a\0b"]) await assert.rejects(core.lookup(entry.ino, encode(name)), code("EINVAL"));
  } finally { await core.destroy(); }
});

test("directory admission and cleanup preserve cancellation and stale errors", async () => {
  const { core, entry } = await fixture();
  const reason = new Error("cancelled"), signal = AbortSignal.abort(reason);
  try {
    await assert.rejects(core.opendir(entry.ino, { signal }), error => error === reason);
    const dh = await core.opendir(entry.ino);
    for (const count of [-1, 0.5, Infinity, NaN]) await assert.rejects(core.readdir(entry.ino, dh, 0n, count), code("EINVAL"));
    await assert.rejects(core.readdir(entry.ino, dh, -1n, 1), code("EINVAL"));
    await assert.rejects(core.readdir(entry.ino, dh, 9223372036854775808n, 1), code("EINVAL"));
    await assert.rejects(core.readdir(entry.ino, dh, 0n, 1, { signal }), error => error === reason);
    await core.destroy();
    await assert.rejects(core.readdir(entry.ino, dh, 0n, 1, { signal }), code("EBADF"));
    await assert.rejects(core.releasedir(entry.ino, dh), code("EBADF"));
  } finally { await core.destroy(); }
});


test("legacy unpaired-surrogate keys are refused instead of aliasing replacement characters", async () => {
  const { core, entry } = await fixture(["\ud800", "\ufffd"]);
  try {
    const dh = await core.opendir(entry.ino);
    await assert.rejects(core.readdir(entry.ino, dh, 0n, 10), code("ENOTSUP"));
    const replacement = await core.lookup(entry.ino, encode("\ufffd"));
    assert.equal(replacement.attr.type, "file");
    await core.forget(replacement.ino, 1);
  } finally { await core.destroy(); }
});


for (const writer of ["single", "batch", "redirect"] as const) test(`native cookies notice ${writer} direct-slot writers`, async () => {
  const { fs, core, entry } = await fixture(["anchor"]);
  try {
    fs.writeMemoryFileInDirFast("/parent/dir/", "anchor", encode("anchor"), false, 0o666);
    const dh = await core.opendir(entry.ino);
    const page = await core.readdir(entry.ino, dh, 0n, 1);
    if (writer === "single") fs.writeMemoryFileInDirFast("/parent/dir/", "new", encode("new"), false, 0o666);
    if (writer === "batch") {
      const hash = (name: string) => { let value = 5381; for (const char of name) value = ((value & 0x1fffff) * 33 ^ char.charCodeAt(0)) & 0x3fffffff; return value; };
      fs.writeMemoryFilesInDirBatchFast("anchor", "/parent/dir/", ["new", "next"], Int32Array.of(hash("new"), hash("next")), [encode("new"), encode("next")], 14, 7, 0o666);
    }
    if (writer === "redirect") {
      const handle = tryOpenMemoryRedirectHandleSync(fs, "/parent/dir/new", false, 0o666);
      assert.ok(handle); handle.close();
    }
    await assert.rejects(core.readdir(entry.ino, dh, page.entries[0]!.nextOffset, 1), code("EAGAIN"));
  } finally { await core.destroy(); }
});


test("directory traversal uses native lookup through symlinks before dotdot", async () => {
  const { fs, core, entry } = await fixture();
  await fs.symlink("parent/dir", "/alias");
  fs.readdir = async () => { throw new Error("legacy array listing"); };
  fs.iterateDirectory = function () { throw new Error("legacy directory iterator"); };
  try {
    const { readFuseDirectory } = await import("../src/fs/fuse-runtime.js");
    const parent = await readFuseDirectory(core, "/alias/..");
    assert.deepEqual(parent.map(value => decode(value.name)), ["dir"]);
    const contents = await readFuseDirectory(core, "/alias/");
    assert.deepEqual(contents.map(value => decode(value.name)), ["a", "b", "c"]);
    const link = await core.lookup(core.root, encode("alias"));
    await assert.rejects(core.opendir(link.ino), code("ENOTDIR"));
    await core.forget(link.ino, 1);
    await entry.forget();
  } finally { await core.destroy(); }
});

test("zero-sized pages validate start, continuation and EOF without moving iteration", async () => {
  const { fs, core, entry } = await fixture();
  const dh = await core.opendir(entry.ino);
  try {
    assert.deepEqual(await core.readdir(entry.ino, dh, 0n, 0), { entries: [], eof: false });
    const first = await core.readdir(entry.ino, dh, 0n, 1);
    const cookie = first.entries[0]!.nextOffset;
    await fs.chmod("/parent/dir", 0o000);
    assert.deepEqual(await core.readdir(entry.ino, dh, cookie, 0), { entries: [], eof: false });
    const remaining = await core.readdir(entry.ino, dh, cookie, 10);
    assert.deepEqual(remaining.entries.map(value => decode(value.name)), ["b", "c"]);
    const end = remaining.entries.at(-1)!.nextOffset;
    assert.deepEqual(await core.readdir(entry.ino, dh, end, 0), { entries: [], eof: false });
    assert.deepEqual(await core.readdir(entry.ino, dh, end, 1), { entries: [], eof: true });
    assert.equal(decode((await core.readdir(entry.ino, dh, 0n, 1)).entries[0]!.name), "a");
  } finally { await core.destroy(); }
});

test("zero-sized validation rejects invalid cookies, stale generations, cancellation and dead handles", async () => {
  const { fs, core, entry } = await fixture();
  const dh = await core.opendir(entry.ino);
  const page = await core.readdir(entry.ino, dh, 0n, 1);
  const cookie = page.entries[0]!.nextOffset;
  for (const offset of [-1n, 4n, 0x10000000000000000n]) {
    await assert.rejects(core.readdir(entry.ino, dh, offset, 0), code("EINVAL"));
  }
  await assert.rejects(core.readdir(core.root, dh, cookie, 0), code("EBADF"));
  const reason = new Error("canceled"), signal = AbortSignal.abort(reason);
  await assert.rejects(core.readdir(entry.ino, dh, cookie, 0, { signal }), error => error === reason);
  await fs.writeFile("/parent/dir/new", encode("new"));
  await assert.rejects(core.readdir(entry.ino, dh, cookie, 0), code("EAGAIN"));
  await assert.rejects(core.readdir(entry.ino, dh, 0n, 0), code("EAGAIN"));
  await core.releasedir(entry.ino, dh);
  await assert.rejects(core.readdir(entry.ino, dh, 0n, 0), code("EBADF"));
  await core.destroy();
  await assert.rejects(core.readdir(entry.ino, dh, 0n, 0, { signal }), code("EBADF"));
});
