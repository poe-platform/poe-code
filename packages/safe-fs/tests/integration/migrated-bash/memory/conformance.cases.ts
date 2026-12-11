import { createNodeFsBridge } from "../../../../src/node/filesystem.js";
import { statFusePath, readFuseDirectory, writeFuseFile, readFuseFile, mkdirFusePath, renameFusePath, removeFusePath, symlinkFusePath, readlinkFusePath, realpathFusePath, linkFusePath, setattrFusePath, accessFusePath, readFuseFileStream } from '../../../../src/runtime-core.js';
import assert from "node:assert/strict";
import test from "node:test";
import { ACCESS_MODES } from "../../../../src/contracts/filesystem.js";
import type { FuseFileSystem } from "../../../../src/runtime-core.js";
import { isFsError } from "../../../../src/contracts/errors.js";
import type { ErrnoCode } from "../../../../src/contracts/errors.js";
import { collectBytes, toByteSource } from "../../../../src/contracts/io.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";

const factory = createMemoryFuseFileSystem;
const encode = (value: string): Uint8Array => new TextEncoder().encode(value);
const decode = (value: Uint8Array): string => new TextDecoder().decode(value);
const rejects = async (action: Promise<unknown>, code: ErrnoCode): Promise<void> => {
  await assert.rejects(action, (error: unknown) => isFsError(error, code));
};

async function filesystem(): Promise<FuseFileSystem> {
  return factory({});
}

test("contract: instances start with isolated, writable directory roots", async () => {
  const first = await filesystem();
  const second = await filesystem();
  assert.equal((await statFusePath(first, "/")).type, "directory");
  assert.deepEqual(await readFuseDirectory(first, "/"), []);
  await writeFuseFile(first, "/only-first", encode("data"));
  await rejects(statFusePath(second, "/only-first"), "ENOENT");
  assert.equal(typeof first.write, "function");
});

test("contract: byte writes and reads preserve arbitrary binary values and isolate buffers", async () => {
  const filesystem = await factory({});
  const original = Uint8Array.from({ length: 256 }, (_, index) => index);
  const expected = new Uint8Array(original);
  await writeFuseFile(filesystem, "/binary", original);
  original.fill(0);
  const received = await readFuseFile(filesystem, "/binary");
  assert.deepEqual(received, expected);
  received.fill(255);
  assert.deepEqual(await readFuseFile(filesystem, "/binary"), expected);
  assert.equal((await statFusePath(filesystem, "/binary")).size, 256n);
});

test("contract: write flags distinguish creation, replacement, and appending", async () => {
  const filesystem = await factory({});
  await writeFuseFile(filesystem, "/file", encode("first"), { flag: "wx", mode: 0o640 });
  await rejects(writeFuseFile(filesystem, "/file", encode("bad"), { flag: "wx" }), "EEXIST");
  await rejects(writeFuseFile(filesystem, "/file", encode("bad"), { flag: "ax" }), "EEXIST");
  await writeFuseFile(filesystem, "/file", encode("!"), { flag: "a", mode: 0o777 });
  assert.equal(decode(await readFuseFile(filesystem, "/file")), "first!");
  assert.equal((await statFusePath(filesystem, "/file")).mode! & 0o777, 0o640);
  await writeFuseFile(filesystem, "/file", encode("next"));
  assert.equal(decode(await readFuseFile(filesystem, "/file")), "next");
  await writeFuseFile(filesystem, "/new", encode("created"), { flag: "a" });
  await writeFuseFile(filesystem, "/exclusive-append", encode("created"), { flag: "ax" });
  assert.equal(decode(await readFuseFile(filesystem, "/new")), "created");
});

test("contract: directories support recursive creation and typed, immediate children", async () => {
  const filesystem = await factory({});
  await rejects(mkdirFusePath(filesystem, "/missing/child"), "ENOENT");
  await mkdirFusePath(filesystem, "/parent/child/grandchild", { recursive: true, mode: 0o750 });
  await mkdirFusePath(filesystem, "/parent/child", { recursive: true });
  await rejects(mkdirFusePath(filesystem, "/parent/child"), "EEXIST");
  await writeFuseFile(filesystem, "/parent/file", encode("value"));
  assert.deepEqual((await readFuseDirectory(filesystem, "/parent")).map(entry => ({ name: decode(entry.name), type: entry.type })), [
    { name: "child", type: "directory" }, { name: "file", type: "file" },
  ]);
  assert.equal((await statFusePath(filesystem, "/parent/child")).mode! & 0o777, 0o750);
  await rejects(readFuseDirectory(filesystem, "/parent/file"), "ENOTDIR");
  await rejects(readFuseFile(filesystem, "/parent"), "EISDIR");
  await rejects(writeFuseFile(filesystem, "/parent", encode("bad")), "EISDIR");
});

test("contract: rename moves directory trees and preserves file identity", async () => {
  const filesystem = await factory({});
  await mkdirFusePath(filesystem, "/source/nested", { recursive: true });
  await writeFuseFile(filesystem, "/source/nested/file", encode("content"));
  const before = await statFusePath(filesystem, "/source/nested/file");
  await renameFusePath(filesystem, "/source", "/destination");
  await rejects(statFusePath(filesystem, "/source"), "ENOENT");
  assert.equal(decode(await readFuseFile(filesystem, "/destination/nested/file")), "content");
  assert.equal((await statFusePath(filesystem, "/destination/nested/file")).ino, before.ino);
  await renameFusePath(filesystem, "/destination", "/destination");
});

test("contract: copy is independent, overwrites, and respects exclusivity", async () => {
  const filesystem = await factory({});
  await writeFuseFile(filesystem, "/source", encode("original"), { mode: 0o600 });
  await createNodeFsBridge(filesystem).copyFile("/source", "/copy");
  assert.equal((await statFusePath(filesystem, "/copy")).mode! & 0o777, 0o600);
  await writeFuseFile(filesystem, "/copy", encode("!"), { flag: "a" });
  assert.equal(decode(await readFuseFile(filesystem, "/source")), "original");
  await rejects(createNodeFsBridge(filesystem).copyFile("/source", "/copy", 1), "EEXIST");
  await createNodeFsBridge(filesystem).copyFile("/source", "/copy");
  assert.equal(decode(await readFuseFile(filesystem, "/copy")), "original");
  await rejects(createNodeFsBridge(filesystem).copyFile("/source", "/source"), "EINVAL");
});

test("contract: removal requires recursion for directories and force only ignores missing paths", async () => {
  const filesystem = await factory({});
  await mkdirFusePath(filesystem, "/tree/nested", { recursive: true });
  await writeFuseFile(filesystem, "/tree/nested/file", encode("value"));
  await rejects(removeFusePath(filesystem, "/tree"), "EISDIR");
  await rejects(removeFusePath(filesystem, "/tree", { force: true }), "EISDIR");
  await removeFusePath(filesystem, "/tree", { recursive: true });
  await rejects(removeFusePath(filesystem, "/tree"), "ENOENT");
  await removeFusePath(filesystem, "/tree", { force: true });
  await rejects(removeFusePath(filesystem, "/", { recursive: true, force: true }), "EBUSY");
  assert.equal((await statFusePath(filesystem, "/")).type, "directory");
});

test("contract: symlinks distinguish stat, lstat, readlink, and realpath", async () => {
  const filesystem = await factory({});
  assert.ok(filesystem.symlink);
  await mkdirFusePath(filesystem, "/directory");
  await writeFuseFile(filesystem, "/directory/target", encode("value"));
  await symlinkFusePath(filesystem, "directory/target", "/link");
  assert.equal(await readlinkFusePath(filesystem, "/link"), "directory/target");
  assert.equal((await statFusePath(filesystem, "/link")).type, "file");
  assert.equal((await statFusePath(filesystem, "/link", { followFinal: false })).type, "symlink");
  assert.equal(await realpathFusePath(filesystem, "/link"), "/directory/target");
  assert.equal(decode(await readFuseFile(filesystem, "/link")), "value");
  await removeFusePath(filesystem, "/link");
  assert.equal(decode(await readFuseFile(filesystem, "/directory/target")), "value");
});

test("contract: permissions and timestamps have usable optional methods", async () => {
  const filesystem = await factory({});
  assert.ok(filesystem.setattr);
  await writeFuseFile(filesystem, "/file", encode("value"));
  await setattrFusePath(filesystem, "/file", { mode: 0o400 });
  await accessFusePath(filesystem, "/file", ACCESS_MODES.R_OK);
  await rejects(accessFusePath(filesystem, "/file", ACCESS_MODES.W_OK), "EACCES");
  await rejects(accessFusePath(filesystem, "/file", ACCESS_MODES.X_OK), "EACCES");
  await setattrFusePath(filesystem, "/file", { atimeNs: 1234500000n, mtimeNs: 6789250000n });
  const stat = await statFusePath(filesystem, "/file");
  assert.equal(stat.atimeNs, 1234500000n);
  assert.equal(stat.mtimeNs, 6789250000n);
  assert.equal(stat.mode! & 0o170000, 0o100000);
});

test("contract: truncation shrinks or zero-fills and defaults to zero", async () => {
  const filesystem = await factory({});
  assert.ok(filesystem.setattr);
  await writeFuseFile(filesystem, "/file", Uint8Array.of(1, 2, 3));
  await setattrFusePath(filesystem, "/file", { size: 5n });
  assert.deepEqual(await readFuseFile(filesystem, "/file"), Uint8Array.of(1, 2, 3, 0, 0));
  await setattrFusePath(filesystem, "/file", { size: 2n });
  assert.deepEqual(await readFuseFile(filesystem, "/file"), Uint8Array.of(1, 2));
  await setattrFusePath(filesystem, "/file", { size: 0n });
  assert.equal((await statFusePath(filesystem, "/file")).size, 0n);
});

test("contract: hardlinks preserve shared contents, inode, and link count", async () => {
  const filesystem = await factory({});
  assert.ok(filesystem.link);
  await writeFuseFile(filesystem, "/file", encode("first"));
  await linkFusePath(filesystem, "/file", "/alias");
  assert.equal((await statFusePath(filesystem, "/file")).ino, (await statFusePath(filesystem, "/alias")).ino);
  assert.equal((await statFusePath(filesystem, "/file")).nlink, 2n);
  await writeFuseFile(filesystem, "/alias", encode("changed"));
  assert.equal(decode(await readFuseFile(filesystem, "/file")), "changed");
  await removeFusePath(filesystem, "/file");
  assert.equal((await statFusePath(filesystem, "/alias")).nlink, 1n);
});

test("contract: streaming round trips bytes and applies half-open read ranges", async () => {
  const filesystem = await factory({});
  assert.equal(typeof filesystem.read, "function");
  assert.ok(filesystem.write);
  await writeFuseFile(filesystem, "/file", toByteSource("0123456789"));
  const chunks = [];
  for await (const chunk of readFuseFileStream(filesystem, "/file", { start: 2, endExclusive: 8, chunkSize: 2 })) chunks.push(chunk);
  assert.deepEqual(chunks.map(decode), ["23", "45", "67"]);
  await writeFuseFile(filesystem, "/file", toByteSource("!"), { flag: "a" });
  assert.equal(decode(await collectBytes(readFuseFileStream(filesystem, "/file"), { maxBytes: 11 })), "0123456789!");
});

test("contract: bounded reads reject overflow and permit exact or empty reads", async () => {
  const filesystem = await factory({});
  await writeFuseFile(filesystem, "/file", Uint8Array.of(1, 2));
  await rejects(readFuseFile(filesystem, "/file", { maxBytes: 1 }), "EFBIG");
  assert.equal((await readFuseFile(filesystem, "/file", { maxBytes: 2 })).byteLength, 2);
  await writeFuseFile(filesystem, "/empty", new Uint8Array());
  assert.equal((await readFuseFile(filesystem, "/empty", { maxBytes: 0 })).byteLength, 0);
});
