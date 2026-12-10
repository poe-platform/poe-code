import { createNodeFsBridge } from "@poe-code/safe-fs";
import { accessFusePath, linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, readFuseFileStream, readlinkFusePath, realpathFusePath, removeFusePath, renameFusePath, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import * as native from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { ACCESS_MODES, collectBytes, isFsError, toByteSource } from "../../../src/contracts/index.js";
import type { FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { openRealFuseFileSystem } from "../../../src/fs/real/index.js";
import { bytes, errno, fixture, text } from "./helpers.js";

test("exports implement the FuseFileSystem contract with an explicitly existing root", async (context) => {
  const { filesystem, root, temporary } = await fixture(context);
  const contract: FuseFileSystem = filesystem;
  assert.equal((await statFusePath(contract, "/")).type, "directory");
  const reopened = await openRealFuseFileSystem(root);
  try {
    assert.equal((await reopened.getattr(reopened.root)).type, "directory");
    assert.equal(typeof reopened.open, "function");
    assert.equal(typeof reopened.read, "function");
  } finally { await reopened.destroy(); }
  await assert.rejects(openRealFuseFileSystem("relative"), errno("EINVAL"));
  await assert.rejects(openRealFuseFileSystem(""), errno("EINVAL"));
  await assert.rejects(openRealFuseFileSystem("/bad\0root"), errno("EINVAL"));
  await assert.rejects(openRealFuseFileSystem(join(temporary, "missing")), errno("ENOENT"));
  await native.writeFile(join(temporary, "file-root"), "file");
  await assert.rejects(openRealFuseFileSystem(join(temporary, "file-root")), errno("ENOTDIR"));
});

test("binary data round-trips without text coercion or shared mutable views", async (context) => {
  const { filesystem, root } = await fixture(context);
  const contract: FuseFileSystem = filesystem;
  const original = new Uint8Array([0, 255, 128, 13, 10, 65]);
  await writeFuseFile(contract, "/binary", original);
  original.fill(1);
  const actual = await readFuseFile(contract, "binary");
  assert.deepEqual(actual, new Uint8Array([0, 255, 128, 13, 10, 65]));
  actual.fill(2);
  assert.deepEqual(await readFuseFile(contract, "binary"), new Uint8Array([0, 255, 128, 13, 10, 65]));
  assert.deepEqual(new Uint8Array(await native.readFile(join(root, "binary"))), new Uint8Array([0, 255, 128, 13, 10, 65]));
});

test("writes replace, append preserves bytes, and exclusive flags never overwrite", async (context) => {
  const { filesystem } = await fixture(context);
  await writeFuseFile(filesystem, "/file", bytes("long original"));
  await writeFuseFile(filesystem, "/file", bytes("new"));
  await writeFuseFile(filesystem, "/file", bytes("+append"), { flag: "a" });
  await writeFuseFile(filesystem, "/file", bytes("+flag"), { flag: "a" });
  assert.equal(text(await readFuseFile(filesystem, "/file")), "new+append+flag");
  for (const flag of ["wx", "ax"] as const) {
    await assert.rejects(writeFuseFile(filesystem, "/file", bytes("bad"), { flag }), errno("EEXIST", "/file"));
    await writeFuseFile(filesystem, `/${flag}`, bytes(flag), { flag });
  }
  await writeFuseFile(filesystem, "/created", bytes("created"), { flag: "a" });
  assert.equal(text(await readFuseFile(filesystem, "/created")), "created");
});

test("empty writes and truncate shrink, extend with zeroes, and default to zero", async (context) => {
  const { filesystem } = await fixture(context);
  await writeFuseFile(filesystem, "file", bytes("abcdef"));
  await setattrFusePath(filesystem, "file", { size: 2n });
  assert.equal(text(await readFuseFile(filesystem, "file")), "ab");
  await setattrFusePath(filesystem, "file", { size: 5n });
  assert.deepEqual(await readFuseFile(filesystem, "file"), new Uint8Array([97, 98, 0, 0, 0]));
  await setattrFusePath(filesystem, "file", { size: 0n });
  assert.equal((await statFusePath(filesystem, "file")).size, 0n);
  await writeFuseFile(filesystem, "empty", new Uint8Array());
  assert.equal((await readFuseFile(filesystem, "empty")).length, 0);
  await assert.rejects(setattrFusePath(filesystem, "missing", { size: 0n }), errno("ENOENT"));
  await assert.rejects(setattrFusePath(filesystem, "file", { size: -1n }), errno("EINVAL"));
});

test("directories support recursive creation, typed entries, and removal", async (context) => {
  const { filesystem } = await fixture(context);
  await mkdirFusePath(filesystem, "/tree/deep", { recursive: true });
  await mkdirFusePath(filesystem, "/tree/deep", { recursive: true });
  await writeFuseFile(filesystem, "/tree/file", bytes("data"));
  await symlinkFusePath(filesystem, "file", "/tree/link");
  assert.deepEqual((await readFuseDirectory(filesystem, "/tree")).map(entry => ({ name: Buffer.from(entry.name).toString(), type: entry.type })).sort((left, right) => left.name.localeCompare(right.name)), [
    { name: "deep", type: "directory" }, { name: "file", type: "file" }, { name: "link", type: "symlink" },
  ]);
  await assert.rejects(mkdirFusePath(filesystem, "/tree"), errno("EEXIST"));
  await assert.rejects(mkdirFusePath(filesystem, "/missing/child"), errno("ENOENT"));
  await assert.rejects(removeFusePath(filesystem, "/tree"), errno("EISDIR"));
  await removeFusePath(filesystem, "/tree", { recursive: true });
  await assert.rejects(statFusePath(filesystem, "/tree"), errno("ENOENT"));
  await removeFusePath(filesystem, "/missing/child", { force: true });
  await assert.rejects(removeFusePath(filesystem, "/missing"), errno("ENOENT"));
});

test("stat metadata exposes host identity, mode, size, and nanosecond times", async (context) => {
  const { filesystem, root } = await fixture(context);
  await writeFuseFile(filesystem, "file", bytes("data"), { mode: 0o600 });
  await setattrFusePath(filesystem, "file", { mode: 0o640 });
  const atimeMs = (Math.floor(Date.now() / 1000) + 86400) * 1000 + 125;
  await setattrFusePath(filesystem, "file", { atimeNs: BigInt(atimeMs) * 1_000_000n, mtimeNs: 1_650_000_000_250_000_000n });
  const stats = await statFusePath(filesystem, "file");
  const host = await native.stat(join(root, "file"), { bigint: true });
  assert.equal(stats.type, "file");
  assert.equal(stats.size, 4n);
  assert.equal(stats.mode! & 0o777, 0o640);
  assert.equal(stats.mode, Number(host.mode));
  assert.equal(stats.ino, host.ino);
  assert.equal(stats.dev, host.dev);
  assert.equal(stats.uid, Number(host.uid));
  assert.equal(stats.gid, Number(host.gid));
  assert.equal(stats.atimeNs, BigInt(atimeMs) * 1_000_000n);
  assert.equal(stats.mtimeNs, 1_650_000_000_250_000_000n);
  assert.equal(typeof stats.ctimeNs, "bigint");
  assert.equal(typeof stats.birthtimeNs, "bigint");
  await mkdirFusePath(filesystem, "private", { mode: 0o700 });
  assert.equal((await statFusePath(filesystem, "private")).mode! & 0o777, 0o700);
  await accessFusePath(filesystem, "file", ACCESS_MODES.R_OK | ACCESS_MODES.W_OK);
  await assert.rejects(accessFusePath(filesystem, "missing"), errno("ENOENT"));
});

test("copy and rename overwrite files and preserve directory trees", async (context) => {
  const { filesystem } = await fixture(context);
  await writeFuseFile(filesystem, "source", bytes("source"), { mode: 0o600 });
  await createNodeFsBridge(filesystem).copyFile("source", "copy");
  await writeFuseFile(filesystem, "source", bytes("changed"));
  assert.equal(text(await readFuseFile(filesystem, "copy")), "source");
  await assert.rejects(createNodeFsBridge(filesystem).copyFile("source", "copy", 1), errno("EEXIST", "source", "copyFile"));
  await createNodeFsBridge(filesystem).copyFile("source", "copy");
  await renameFusePath(filesystem, "source", "copy");
  assert.equal(text(await readFuseFile(filesystem, "copy")), "changed");
  await assert.rejects(statFusePath(filesystem, "source"), errno("ENOENT"));
  await mkdirFusePath(filesystem, "tree/deep", { recursive: true });
  await writeFuseFile(filesystem, "tree/deep/file", bytes("nested"));
  await renameFusePath(filesystem, "tree", "moved");
  assert.equal(text(await readFuseFile(filesystem, "moved/deep/file")), "nested");
  await assert.rejects(createNodeFsBridge(filesystem).copyFile("moved", "bad-copy"), (error) => isFsError(error, "EISDIR") || isFsError(error, "ENOTSUP"));
  await assert.rejects(createNodeFsBridge(filesystem).rename("missing", "destination"), (error: unknown) => {
    errno("ENOENT", "missing", "rename")(error);
    assert.equal((error as { dest: string }).dest, "destination");
    return true;
  });
});

test("relative and absolute symlinks have virtual readlink and realpath semantics", async (context) => {
  const { filesystem, root } = await fixture(context);
  await mkdirFusePath(filesystem, "dir");
  await writeFuseFile(filesystem, "dir/file", bytes("target"));
  await symlinkFusePath(filesystem, "dir/file", "relative");
  await symlinkFusePath(filesystem, "/dir/file", "absolute");
  await symlinkFusePath(filesystem, "/dir", "directory-link");
  assert.equal(await readlinkFusePath(filesystem, "relative"), "dir/file");
  assert.equal(await readlinkFusePath(filesystem, "absolute"), "/dir/file");
  assert.equal(await native.readlink(join(root, "absolute")), "/dir/file");
  assert.equal((await statFusePath(filesystem, "relative", { followFinal: false })).type, "symlink");
  assert.equal((await statFusePath(filesystem, "relative")).type, "file");
  assert.equal(await realpathFusePath(filesystem, "directory-link/file"), "/dir/file");
  assert.equal(await realpathFusePath(filesystem, "/"), "/");
  assert.equal(text(await readFuseFile(filesystem, "absolute")), "target");
  await writeFuseFile(filesystem, "relative", bytes("+append"), { flag: "a" });
  await setattrFusePath(filesystem, "absolute", { size: 6n });
  await setattrFusePath(filesystem, "absolute", { mode: 0o600 });
  assert.equal(text(await readFuseFile(filesystem, "dir/file")), "target");
  assert.equal((await statFusePath(filesystem, "dir/file")).mode! & 0o777, 0o600);
});

test("dangling links are inspectable and ordinary writes create their in-root targets", async (context) => {
  const { filesystem } = await fixture(context);
  await symlinkFusePath(filesystem, "missing", "dangling");
  assert.equal((await statFusePath(filesystem, "dangling", { followFinal: false })).type, "symlink");
  assert.equal(await readlinkFusePath(filesystem, "dangling"), "missing");
  await assert.rejects(statFusePath(filesystem, "dangling"), errno("ENOENT"));
  for (const flag of ["wx", "ax"] as const) {
    await assert.rejects(writeFuseFile(filesystem, "dangling", bytes("bad"), { flag }), errno("EEXIST"));
  }
  await writeFuseFile(filesystem, "dangling", bytes("created"));
  assert.equal(text(await readFuseFile(filesystem, "missing")), "created");
  await removeFusePath(filesystem, "dangling");
  assert.equal(text(await readFuseFile(filesystem, "missing")), "created");
});

test("copy follows symlinks while exclusive copy and rename operate on destination entries", async (context) => {
  const { filesystem } = await fixture(context);
  await writeFuseFile(filesystem, "source", bytes("new"));
  await writeFuseFile(filesystem, "target", bytes("old"));
  await symlinkFusePath(filesystem, "source", "source-link");
  await symlinkFusePath(filesystem, "target", "target-link");
  await createNodeFsBridge(filesystem).copyFile("source-link", "target-link");
  assert.equal(text(await readFuseFile(filesystem, "target")), "new");
  assert.equal((await statFusePath(filesystem, "target-link", { followFinal: false })).type, "symlink");
  await symlinkFusePath(filesystem, "absent", "dangling");
  await assert.rejects(createNodeFsBridge(filesystem).copyFile("source", "dangling", 1), errno("EEXIST"));
  await renameFusePath(filesystem, "source-link", "moved-link");
  assert.equal((await statFusePath(filesystem, "moved-link", { followFinal: false })).type, "symlink");
  await renameFusePath(filesystem, "source", "target-link");
  assert.equal((await statFusePath(filesystem, "target-link", { followFinal: false })).type, "file");
  assert.equal(text(await readFuseFile(filesystem, "target")), "new");
});

test("hardlinks share inode and data, and removing one preserves the other", async (context) => {
  const { filesystem } = await fixture(context);
  await writeFuseFile(filesystem, "first", bytes("first"));
  await linkFusePath(filesystem, "first", "second");
  assert.equal((await statFusePath(filesystem, "first")).ino, (await statFusePath(filesystem, "second")).ino);
  assert.equal((await statFusePath(filesystem, "first")).nlink, 2n);
  await writeFuseFile(filesystem, "second", bytes("+second"), { flag: "a" });
  assert.equal(text(await readFuseFile(filesystem, "first")), "first+second");
  await assert.rejects(linkFusePath(filesystem, "first", "second"), errno("EEXIST"));
  await removeFusePath(filesystem, "first");
  assert.equal((await statFusePath(filesystem, "second")).nlink, 1n);
});

test("common type errors use contract FsError with virtual paths and errno", async (context) => {
  const { filesystem } = await fixture(context);
  await writeFuseFile(filesystem, "file", bytes("file"));
  await mkdirFusePath(filesystem, "dir");
  await assert.rejects(readFuseFile(filesystem, "absent"), errno("ENOENT", "absent"));
  await assert.rejects(readFuseFile(filesystem, "dir"), errno("EISDIR"));
  await assert.rejects(writeFuseFile(filesystem, "dir", bytes("bad")), errno("EISDIR"));
  await assert.rejects(readFuseDirectory(filesystem, "file"), errno("ENOTDIR"));
  await assert.rejects(statFusePath(filesystem, "file/child"), errno("ENOTDIR"));
  await assert.rejects(writeFuseFile(filesystem, "file/child", bytes("bad")), errno("ENOTDIR"));
  await assert.rejects(readlinkFusePath(filesystem, "file"), errno("EINVAL"));
  await assert.rejects(setattrFusePath(filesystem, "missing", { mode: 0o600 }), errno("ENOENT"));
});

test("bounded reads enforce exact byte limits including an empty file", async (context) => {
  const { filesystem } = await fixture(context);
  await writeFuseFile(filesystem, "data", new Uint8Array([0, 1, 2, 3]));
  assert.equal((await readFuseFile(filesystem, "data", { maxBytes: 4 })).length, 4);
  await assert.rejects(readFuseFile(filesystem, "data", { maxBytes: 3 }), errno("EFBIG", "data", "readFile"));
  await assert.rejects(readFuseFile(filesystem, "data", { maxBytes: 0 }), errno("EFBIG"));
  await writeFuseFile(filesystem, "empty", new Uint8Array());
  assert.equal((await readFuseFile(filesystem, "empty", { maxBytes: 0 })).length, 0);
  await assert.rejects(readFuseFile(filesystem, "data", { maxBytes: -1 }), errno("EINVAL"));
});

test("byte streams honor offsets, chunk size, end-exclusive limits, and early return", async (context) => {
  const { filesystem } = await fixture(context);
  await writeFuseFile(filesystem, "data", (async function* () {
    yield bytes("abc"); yield new Uint8Array(); yield bytes("defghi");
  })());
  const chunks: Uint8Array[] = [];
  for await (const chunk of readFuseFileStream(filesystem, "data", { start: 2, endExclusive: 8, chunkSize: 2 })) chunks.push(chunk);
  assert.deepEqual(chunks.map(text), ["cd", "ef", "gh"]);
  assert.deepEqual(await collectBytes(readFuseFileStream(filesystem, "data", { start: 50 }), { maxBytes: 100 }), new Uint8Array());
  assert.deepEqual(await collectBytes(readFuseFileStream(filesystem, "data", { start: 3, endExclusive: 3 }), { maxBytes: 0 }), new Uint8Array());
  const iterator = readFuseFileStream(filesystem, "data", { chunkSize: 1 })[Symbol.asyncIterator]();
  assert.equal(text((await iterator.next()).value!), "a");
  await iterator.return!(undefined);
  await writeFuseFile(filesystem, "data", toByteSource("+append"), { flag: "a" });
  assert.equal(text(await readFuseFile(filesystem, "data")), "abcdefghi+append");
  await assert.rejects(collectBytes(readFuseFileStream(filesystem, "data", { chunkSize: 0 }), { maxBytes: 100 }), errno("EINVAL"));
  await assert.rejects(collectBytes(readFuseFileStream(filesystem, "data", { start: 2, endExclusive: 1 }), { maxBytes: 100 }), errno("EINVAL"));
});

test("stream failure closes files and preserves explicitly documented partial writes", async (context) => {
  const { filesystem } = await fixture(context);
  const reason = new Error("source failed");
  await assert.rejects(writeFuseFile(filesystem, "partial", (async function* () {
    yield bytes("prefix");
    throw reason;
  })()), error => error === reason);
  assert.equal(text(await readFuseFile(filesystem, "partial")), "prefix");
  await renameFusePath(filesystem, "partial", "closed");
  await removeFusePath(filesystem, "closed");
});

test("cancellation preserves the abort reason and stops a streaming write", async (context) => {
  const { filesystem } = await fixture(context);
  const controller = new AbortController();
  const reason = new Error("stop now");
  await assert.rejects(writeFuseFile(filesystem, "partial", (async function* () {
    yield bytes("first");
    controller.abort(reason);
    yield bytes("never");
  })(), { signal: controller.signal }), (error) => error === reason);
  assert.equal(text(await readFuseFile(filesystem, "partial")), "first");
  const operations = [
    () => readFuseFile(filesystem, "partial", { signal: controller.signal }),
    () => writeFuseFile(filesystem, "never-created", bytes("bad"), { signal: controller.signal }),
    () => mkdirFusePath(filesystem, "never-dir", { signal: controller.signal }),
    () => removeFusePath(filesystem, "partial", { signal: controller.signal }),
    () => renameFusePath(filesystem, "partial", "never-move", { signal: controller.signal }),
  ];
  for (const operation of operations) await assert.rejects(operation(), (error) => error === reason);
  await assert.rejects(createNodeFsBridge(filesystem, { signal: controller.signal }).copyFile("partial", "never-copy"), {
    name: "AbortError", code: "ABORT_ERR",
  });
  assert.deepEqual((await readFuseDirectory(filesystem, "/")).map((entry) => Buffer.from(entry.name).toString()), ["partial"]);
});
