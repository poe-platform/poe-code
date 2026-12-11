import { runCopy } from "./identity-authority-review/implementation/support.js";
import { realpathFusePath } from "@poe-code/safe-fs/runtime-core";
import { accessFusePath, linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, readFuseFileStream, readlinkFusePath, removeFusePath, renameFusePath, setattrFusePath, statFusePath, symlinkFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../../src/contracts/errors.js";
import type { ErrnoCode } from "../../../src/contracts/errors.js";
import type { FsOptions } from "../../../src/contracts/filesystem.js";

import { collectBytes, toByteSource } from "../../../src/contracts/io.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";

const bytes = new Uint8Array([0, 1, 2, 127, 128, 255]);
const encode = (value: string): Uint8Array => new TextEncoder().encode(value);
const decode = (value: Uint8Array): string => new TextDecoder().decode(value);
const errno = (code: ErrnoCode) => (error: unknown): boolean => error instanceof FsError && error.code === code;

async function directory(fs: FuseFileSystem, path: string, options: FsOptions = {}) {
  const entries = await readFuseDirectory(fs, path, options);
  return entries.map(entry => ({ name: decode(entry.name), type: entry.type })).sort((a, b) => a.name.localeCompare(b.name));
}

type Overrides = { [Key in keyof FuseFileSystem]?: FuseFileSystem[Key] | undefined };

function backend(overrides: Overrides = {}, base = createMemoryFuseFileSystem()): FuseFileSystem {
  return new Proxy(base, {
    get(target, key) {
      if (Object.hasOwn(overrides, key)) return Reflect.get(overrides, key);
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function fixture() {
  const root = createMemoryFuseFileSystem();
  const disk = createMemoryFuseFileSystem();
  return { fs: createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/disk", core: disk, readOnly: false }]), root, disk };
}

for (const prefix of ["", "/disk"]) {
  test(`contract ${prefix || "root"}: binary writes, append, exclusive flags, stat and remove`, async () => {
    const { fs } = fixture();
    await mkdirFusePath(fs, `${prefix}/dir`);
    await writeFuseFile(fs, `${prefix}/dir/file`, bytes, { mode: 0o600 });
    await writeFuseFile(fs, `${prefix}/dir/file`, new Uint8Array([42]), { flag: "a" });
    assert.deepEqual(await readFuseFile(fs, `${prefix}/dir/file`), new Uint8Array([...bytes, 42]));
    await assert.rejects(readFuseFile(fs, `${prefix}/dir/file`, { maxBytes: 2 }), errno("EFBIG"));
    await assert.rejects(writeFuseFile(fs, `${prefix}/dir/file`, bytes, { flag: "wx" }), errno("EEXIST"));
    await assert.rejects(writeFuseFile(fs, `${prefix}/dir/file`, bytes, { flag: "ax" }), errno("EEXIST"));
    assert.equal((await statFusePath(fs, `${prefix}/dir/file`)).mode! & 0o777, 0o600);
    assert.equal((await statFusePath(fs, `${prefix}/dir/file`, { followFinal: false })).type, "file");
    await accessFusePath(fs, `${prefix}/dir/file`, 6);
    await removeFusePath(fs, `${prefix}/dir`, { recursive: true });
    await removeFusePath(fs, `${prefix}/missing`, { force: true });
    await assert.rejects(statFusePath(fs, `${prefix}/dir`), errno("ENOENT"));
  });

  test(`contract ${prefix || "root"}: mkdir, copy, rename, realpath and directory entries`, async () => {
    const { fs } = fixture();
    await mkdirFusePath(fs, `${prefix}/parent/child/`, { recursive: true });
    await mkdirFusePath(fs, `${prefix}/parent/child`, { recursive: true });
    await writeFuseFile(fs, `${prefix}/parent/child/file`, bytes);
    await writeFuseFile(fs, `${prefix}/parent/copied`, readFuseFileStream(fs, `${prefix}/parent/child/file`), { flag: "wx" });
    await assert.rejects(writeFuseFile(fs, `${prefix}/parent/copied`, readFuseFileStream(fs, `${prefix}/parent/child/file`), { flag: "wx" }), errno("EEXIST"));
    await renameFusePath(fs, `${prefix}/parent/copied`, `${prefix}/parent/renamed`);
    assert.deepEqual(await readFuseFile(fs, `${prefix}/parent/renamed`), bytes);
    assert.equal(await realpathFusePath(fs, `${prefix}/parent//child/../renamed`), `${prefix}/parent/renamed`);
    assert.deepEqual(await directory(fs, `${prefix}/parent`), [
      { name: "child", type: "directory" }, { name: "renamed", type: "file" },
    ]);
  });

  test(`contract ${prefix || "root"}: optional metadata, hardlinks and bounded streams`, async () => {
    const { fs } = fixture();
    await writeFuseFile(fs, `${prefix}/file`, toByteSource(bytes));
    await linkFusePath(fs, `${prefix}/file`, `${prefix}/alias`);
    await setattrFusePath(fs, `${prefix}/alias`, { size: 3n });
    await setattrFusePath(fs, `${prefix}/alias`, { mode: 0o640 });
    await setattrFusePath(fs, `${prefix}/alias`, {atimeNs:1_000_000_000n,mtimeNs:2_000_000_000n});
    const stat = await statFusePath(fs, `${prefix}/file`);
    assert.equal(stat.size, 3n);
    assert.equal(stat.mode! & 0o777, 0o640);
    assert.equal(stat.mtimeNs, 2000000000n);
    assert.equal(stat.ino, (await statFusePath(fs, `${prefix}/alias`)).ino);
    assert.deepEqual(await collectBytes(readFuseFileStream(fs, `${prefix}/file`, { start: 1, endExclusive: 3, chunkSize: 1 }), { maxBytes: 2 }), bytes.slice(1, 3));
  });
}

test("configuration snapshots mounts and rejects ambiguous normalized keys", async () => {
  const root = createMemoryFuseFileSystem();
  const disk = createMemoryFuseFileSystem();
  const mounts = [
    { path: "/", core: root, readOnly: false },
    { path: "/disk", core: disk, readOnly: false },
  ];
  const fs = createMountFuseFileSystem(mounts);
  mounts[1]!.path = "/changed";
  mounts.push({ path: "/later", core: createMemoryFuseFileSystem(), readOnly: false });
  assert.deepEqual(await directory(fs, "/"), [{ name: "disk", type: "directory" }]);
  for (const invalid of [
    { "relative": disk }, { "/": disk }, { "/first/../disk//": disk },
    { "/disk": disk, "/disk/.": createMemoryFuseFileSystem() },
  ]) assert.throws(() => createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, ...Object.entries(invalid).map(([path, core]) => ({ path, core, readOnly: false }))]), errno("EINVAL"));
  assert.throws(() => createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/bad\u0000", core: disk, readOnly: false }]), errno("EINVAL"));
});

test("one backing store can be mounted at multiple locations without losing alias identity", async () => {
  const root = createMemoryFuseFileSystem();
  const fs = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/first", core: root, readOnly: false },
    { path: "/second", core: root, readOnly: false },
  ]);
  await writeFuseFile(fs, "/first/file", encode("shared"));
  assert.equal(decode(await readFuseFile(fs, "/second/file")), "shared");
  assert.deepEqual(await statFusePath(fs, "/first/file"), await statFusePath(fs, "/second/file"));
  assert.match((await runCopy(fs, "/first/file", "/second/file")).stderr, /same file/u);
  assert.equal(decode(await readFuseFile(fs, "/file")), "shared");
  assert.equal((await runCopy(fs, "/first/file", "/second/distinct")).exitCode, 0);
  assert.equal(decode(await readFuseFile(fs, "/distinct")), "shared");
});

test("longest component prefix distinguishes siblings and nested mounts", async () => {
  const root = createMemoryFuseFileSystem();
  const short = createMemoryFuseFileSystem();
  const sibling = createMemoryFuseFileSystem();
  const nested = createMemoryFuseFileSystem();
  const fs = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/data", core: short, readOnly: false },
    { path: "/database", core: sibling, readOnly: false },
    { path: "/data/nested", core: nested, readOnly: false },
  ]);
  await writeFuseFile(fs, "/data/file", encode("short"));
  await writeFuseFile(fs, "/database/file", encode("sibling"));
  await writeFuseFile(fs, "/data/nested/file", encode("nested"));
  await writeFuseFile(fs, "/data-more", encode("root"));
  assert.equal(decode(await readFuseFile(short, "/file")), "short");
  assert.equal(decode(await readFuseFile(sibling, "/file")), "sibling");
  assert.equal(decode(await readFuseFile(nested, "/file")), "nested");
  assert.equal(decode(await readFuseFile(root, "/data-more")), "root");
  assert.equal(await realpathFusePath(fs, "data//nested/./file"), "/data/nested/file");
});

test("nested synthetic parents provide consistent stat, access, realpath and merged listings", async () => {
  const root = createMemoryFuseFileSystem();
  const fs = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/deep/parent/one", core: createMemoryFuseFileSystem(), readOnly: false },
    { path: "/deep/parent/two", core: createMemoryFuseFileSystem(), readOnly: false },
    { path: "/deep/other", core: createMemoryFuseFileSystem(), readOnly: false },
  ]);
  await writeFuseFile(root, "/ordinary", bytes);
  assert.deepEqual(await directory(fs, "/"), [{ name: "deep", type: "directory" }, { name: "ordinary", type: "file" }]);
  assert.deepEqual(await directory(fs, "/deep"), [{ name: "other", type: "directory" }, { name: "parent", type: "directory" }]);
  assert.deepEqual(await directory(fs, "/deep/parent"), [{ name: "one", type: "directory" }, { name: "two", type: "directory" }]);
  const first = await statFusePath(fs, "/deep/parent/");
  assert.equal(first.type, "directory");
  assert.equal(first.mode, 0o40555);
  assert.deepEqual(await statFusePath(fs, "/deep/parent", { followFinal: false }), first);
  await accessFusePath(fs, "/deep/parent", 5);
  await assert.rejects(accessFusePath(fs, "/deep/parent", 2), errno("EROFS"));
  assert.equal(await realpathFusePath(fs, "/deep/parent/one/.."), "/deep/parent");
  await assert.rejects(readFuseFile(fs, "/deep"), errno("EISDIR"));
  await assert.rejects(writeFuseFile(fs, "/deep/new", bytes), errno("EROFS"));
  await assert.rejects(mkdirFusePath(fs, "/deep/new", { recursive: true }), errno("EROFS"));
  await mkdirFusePath(fs, "/deep/parent", { recursive: true });
  assert.deepEqual(await directory(root, "/"), [{ name: "ordinary", type: "file" }]);
});

for (const hiddenType of ["file", "symlink", "directory"] as const) {
  test(`mount ancestors hide underlying ${hiddenType} without leaking its descendants`, async () => {
    const root = createMemoryFuseFileSystem();
    await mkdirFusePath(root, "/private");
    await writeFuseFile(root, "/private/secret", bytes);
    if (hiddenType === "file") await writeFuseFile(root, "/ancestor", bytes);
    if (hiddenType === "symlink") await symlinkFusePath(root, "/private", "/ancestor");
    if (hiddenType === "directory") {
      await mkdirFusePath(root, "/ancestor");
      await writeFuseFile(root, "/ancestor/visible", bytes);
      await writeFuseFile(root, "/ancestor/store", bytes);
    }
    const disk = createMemoryFuseFileSystem();
    const fs = createMountFuseFileSystem([
      { path: "/", core: root, readOnly: false },
      { path: "/ancestor/store", core: disk, readOnly: false },
    ]);
    assert.equal((await statFusePath(fs, "/ancestor")).type, "directory");
    assert.equal((await statFusePath(fs, "/ancestor", { followFinal: false })).type, "directory");
    assert.deepEqual(await directory(fs, "/ancestor"), hiddenType === "directory"
      ? [{ name: "store", type: "directory" }, { name: "visible", type: "file" }]
      : [{ name: "store", type: "directory" }]);
    assert.equal((await directory(fs, "/")).find((entry) => entry.name === "ancestor")?.type, "directory");
    await assert.rejects(readFuseFile(fs, "/ancestor/secret"), errno("ENOENT"));
    if (hiddenType === "directory") {
      await writeFuseFile(fs, "/ancestor/secret", bytes);
      assert.deepEqual(await readFuseFile(fs, "/ancestor/secret"), bytes);
    } else {
      await assert.rejects(writeFuseFile(fs, "/ancestor/secret", bytes), errno("EROFS"));
    }
    await writeFuseFile(fs, "/ancestor/store/public", bytes);
    assert.deepEqual(await readFuseFile(disk, "/public"), bytes);
    assert.deepEqual(await directory(fs, "/ancestor/store"), [{ name: "public", type: "file" }]);
    assert.deepEqual(await readFuseFile(root, "/private/secret"), bytes);
  });
}

test("mount roots hide underlying directories and nested mounts hide backend entries", async () => {
  const { root, disk } = fixture();
  await mkdirFusePath(root, "/disk");
  await writeFuseFile(root, "/disk/hidden", bytes);
  await mkdirFusePath(disk, "/nested");
  await writeFuseFile(disk, "/nested/hidden", bytes);
  await writeFuseFile(disk, "/ordinary", bytes);
  const nested = createMemoryFuseFileSystem();
  const fs = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/disk", core: disk, readOnly: false },
    { path: "/disk/nested", core: nested, readOnly: false },
  ]);
  assert.deepEqual(await directory(fs, "/disk"), [{ name: "nested", type: "directory" }, { name: "ordinary", type: "file" }]);
  assert.deepEqual(await directory(fs, "/disk/nested"), []);
  await assert.rejects(readFuseFile(fs, "/disk/hidden"), errno("ENOENT"));
  await assert.rejects(readFuseFile(fs, "/disk/nested/hidden"), errno("ENOENT"));
});

test("absolute symlinks are mount-local, and chains resolve before dotdot", async () => {
  const { fs, root, disk } = fixture();
  await writeFuseFile(root, "/value", encode("root"));
  await mkdirFusePath(disk, "/dir/sub", { recursive: true });
  await writeFuseFile(disk, "/value", encode("disk"));
  await writeFuseFile(disk, "/dir/value", encode("parent"));
  await symlinkFusePath(fs, "/value", "/disk/absolute");
  await symlinkFusePath(fs, "absolute", "/disk/chain");
  await symlinkFusePath(fs, "/dir/sub", "/disk/directory");
  assert.equal(decode(await readFuseFile(fs, "/disk/chain")), "disk");
  assert.equal(await readlinkFusePath(fs, "/disk/absolute"), "/value");
  assert.equal(await realpathFusePath(fs, "/disk/chain"), "/disk/value");
  assert.equal(decode(await readFuseFile(fs, "/disk/directory/../value")), "parent");
  assert.equal(await realpathFusePath(fs, "/disk/directory/.."), "/disk/dir");
  assert.equal((await statFusePath(fs, "/disk/directory", { followFinal: false })).type, "symlink");
  assert.equal((await statFusePath(fs, "/disk/directory/", { followFinal: false })).type, "directory");
});

test("dangling symlinks permit ordinary creation and reject exclusive creation", async () => {
  const { fs, disk } = fixture();
  await symlinkFusePath(fs, "/target", "/disk/dangling");
  assert.equal((await statFusePath(fs, "/disk/dangling", { followFinal: false })).type, "symlink");
  assert.equal(await readlinkFusePath(fs, "/disk/dangling"), "/target");
  await assert.rejects(statFusePath(fs, "/disk/dangling"), errno("ENOENT"));
  await assert.rejects(writeFuseFile(fs, "/disk/dangling", bytes, { flag: "wx" }), errno("EEXIST"));
  await assert.rejects(statFusePath(disk, "/target", { followFinal: false }), errno("ENOENT"));
  await writeFuseFile(fs, "/disk/dangling", bytes);
  assert.deepEqual(await readFuseFile(disk, "/target"), bytes);
  await removeFusePath(fs, "/disk/dangling");
  assert.deepEqual(await readFuseFile(disk, "/target"), bytes);
});

test("symlink expansion bound accepts 40 links and rejects chains and cycles beyond it", async () => {
  const { fs, disk } = fixture();
  await writeFuseFile(disk, "/target", bytes);
  for (let index = 40; index >= 0; index--) await symlinkFusePath(disk, index === 40 ? "/target" : `/link${index + 1}`, `/link${index}`);
  assert.deepEqual(await readFuseFile(fs, "/disk/link1"), bytes);
  await assert.rejects(readFuseFile(fs, "/disk/link0"), errno("ELOOP"));
  await symlinkFusePath(disk, "cycle-b", "/cycle-a");
  await symlinkFusePath(disk, "cycle-a", "/cycle-b");
  await assert.rejects(realpathFusePath(fs, "/disk/cycle-a"), errno("ELOOP"));
});

for (const target of ["../victim", "/../victim", "../../disk/victim", "/nested/victim", "nested/../victim"]) {
  test(`symlink boundary rejects target ${target} without touching sibling or nested data`, async () => {
    const { root, disk } = fixture();
    const nested = createMemoryFuseFileSystem();
    const fs = createMountFuseFileSystem([
      { path: "/", core: root, readOnly: false },
      { path: "/disk", core: disk, readOnly: false },
      { path: "/disk/nested", core: nested, readOnly: false },
    ]);
    await writeFuseFile(root, "/victim", bytes);
    await writeFuseFile(disk, "/victim", bytes);
    await writeFuseFile(nested, "/victim", bytes);
    await symlinkFusePath(fs, target, "/disk/escape");
    await assert.rejects(readFuseFile(fs, "/disk/escape"), errno("EACCES"));
    await assert.rejects(writeFuseFile(fs, "/disk/escape", encode("changed")), errno("EACCES"));
    assert.equal(await readlinkFusePath(fs, "/disk/escape"), target);
    assert.deepEqual(await readFuseFile(root, "/victim"), bytes);
    assert.deepEqual(await readFuseFile(disk, "/victim"), bytes);
    assert.deepEqual(await readFuseFile(nested, "/victim"), bytes);
    await removeFusePath(fs, "/disk/escape");
  });
}

test("symlink pinning also rejects caller suffix crossings and root aliases into mounted backends", async () => {
  const { root, disk } = fixture();
  const fs = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/disk", core: disk, readOnly: false },
    { path: "/disk/nested", core: createMemoryFuseFileSystem(), readOnly: false },
  ]);
  await symlinkFusePath(disk, "/", "/alias");
  await symlinkFusePath(root, "/disk", "/root-alias");
  assert.equal(await realpathFusePath(fs, "/disk/alias"), "/disk");
  await assert.rejects(statFusePath(fs, "/disk/alias/nested"), errno("EACCES"));
  await assert.rejects(statFusePath(fs, "/disk/alias/.."), errno("EACCES"));
  await assert.rejects(statFusePath(fs, "/root-alias"), errno("EACCES"));
  assert.equal(await realpathFusePath(fs, "/disk/../disk/nested/.."), "/disk");
});

test("missing and nondirectory components cannot be removed by lexical dotdot normalization", async () => {
  const { fs } = fixture();
  await writeFuseFile(fs, "/disk/file", bytes);
  await assert.rejects(statFusePath(fs, "/missing/../disk"), errno("ENOENT"));
  await assert.rejects(statFusePath(fs, "/disk/file/../file"), errno("ENOTDIR"));
  await assert.rejects(statFusePath(fs, "/disk/file/"), errno("ENOTDIR"));
  await assert.rejects(statFusePath(fs, ""), errno("ENOENT"));
  await assert.rejects(statFusePath(fs, "/disk/bad\0"), errno("EINVAL"));
  assert.equal(await realpathFusePath(fs, "////./../disk/.."), "/");
});

test("trailing slash entry mutations cannot delete or rename a symlink referent", async () => {
  const { fs } = fixture();
  await mkdirFusePath(fs, "/disk/dir/");
  await writeFuseFile(fs, "/disk/dir/file", bytes);
  await symlinkFusePath(fs, "dir", "/disk/link");
  await assert.rejects(removeFusePath(fs, "/disk/link/", { recursive: true }), errno("ENOTDIR"));
  await assert.rejects(renameFusePath(fs, "/disk/link/", "/disk/moved"), errno("ENOTDIR"));
  await assert.rejects(renameFusePath(fs, "/disk/dir", "/disk/link/"), errno("ENOTDIR"));
  await assert.rejects(writeFuseFile(fs, "/disk/missing/", bytes), errno("ENOENT"));
  await assert.rejects(removeFusePath(fs, "/disk/dir/.", { recursive: true }), errno("EINVAL"));
  await renameFusePath(fs, "/disk/dir/", "/disk/moved/");
  assert.deepEqual(await readFuseFile(fs, "/disk/moved/file"), bytes);
  assert.equal((await statFusePath(fs, "/disk/link", { followFinal: false })).type, "symlink");
});

for (const path of ["/", "//", "/.", "/..", "/disk/..", "/disk", "/disk/", "/parent", "/parent/deep"]) {
  test(`protected namespace ${path} cannot be mutated through any writing dispatcher`, async () => {
    const { root, disk } = fixture();
    const fs = createMountFuseFileSystem([
      { path: "/", core: root, readOnly: false },
      { path: "/disk", core: disk, readOnly: false },
      { path: "/parent/deep/store", core: createMemoryFuseFileSystem(), readOnly: false },
    ]);
    await writeFuseFile(fs, "/ordinary", bytes);
    const terminalDot = ["/.", "/..", "/disk/.."].includes(path);
    const entryCode = terminalDot ? "EINVAL" : path === "/parent/deep" ? "EROFS" : "EBUSY";
    const renameCode = path === "/parent/deep" ? "EROFS" : "EBUSY";
    await assert.rejects(renameFusePath(fs, path, "/changed"), errno(renameCode));
    await assert.rejects(renameFusePath(fs, "/ordinary", path), errno(renameCode));
    await assert.rejects(removeFusePath(fs, path, { recursive: true, force: true }), errno(entryCode));
    await assert.rejects(mkdirFusePath(fs, path), errno(terminalDot ? "EEXIST" : entryCode));
    const linkCode = terminalDot || path === "/disk/" ? "EEXIST" : entryCode;
    await assert.rejects(symlinkFusePath(fs, "ordinary", path), errno(linkCode));
    await assert.rejects(linkFusePath(fs, "/ordinary", path), errno(linkCode));
    for (const operation of [
      () => writeFuseFile(fs, path, readFuseFileStream(fs, "/ordinary")),
      () => writeFuseFile(fs, path, bytes),
      () => writeFuseFile(fs, path, bytes, { flag: "a" }),
      () => writeFuseFile(fs, path, toByteSource(bytes)),
    ]) await assert.rejects(operation(), errno("EISDIR"));
    for (const attributes of [{ mode: 0o777 }, { atimeNs: 1000000n, mtimeNs: 2000000n }, { size: 0n }]) {
      await assert.rejects(setattrFusePath(fs, path, attributes), errno("EBUSY"));
    }
    assert.deepEqual(await readFuseFile(fs, "/ordinary"), bytes);
    assert.equal((await statFusePath(fs, path)).type, "directory");
  });
}

test("existing directories containing mounts are protected even through same-backend symlinks", async () => {
  const root = createMemoryFuseFileSystem();
  await mkdirFusePath(root, "/parent");
  await symlinkFusePath(root, "/parent", "/alias");
  const fs = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/parent/store", core: createMemoryFuseFileSystem(), readOnly: false },
  ]);
  await writeFuseFile(fs, "/parent/ordinary", bytes);
  await assert.rejects(removeFusePath(fs, "/parent", { recursive: true }), errno("EBUSY"));
  await assert.rejects(setattrFusePath(fs, "/alias", { mode: 0 }), errno("EBUSY"));
  await assert.rejects(renameFusePath(fs, "/parent", "/moved"), errno("EBUSY"));
  await removeFusePath(fs, "/parent/ordinary");
  await removeFusePath(fs, "/alias");
  assert.equal((await statFusePath(fs, "/parent/store")).type, "directory");
});

test("cross-mount copyFile transfers bytes without deleting its source", async () => {
  const { fs, root, disk } = fixture();
  await writeFuseFile(root, "/source", bytes);
  await writeFuseFile(disk, "/destination", encode("old"));
  assert.equal((await runCopy(fs, "/source", "/disk/destination")).exitCode, 0);
  assert.deepEqual(await readFuseFile(disk, "/destination"), bytes);
  assert.deepEqual(await readFuseFile(root, "/source"), bytes);
  await writeFuseFile(fs, "/returned", readFuseFileStream(fs, "/disk/destination"), { flag: "wx" });
  assert.deepEqual(await readFuseFile(root, "/returned"), bytes);
  await assert.rejects(writeFuseFile(fs, "/disk/destination", readFuseFileStream(fs, "/source"), { flag: "wx" }), errno("EEXIST"));
});

for (const method of ["rename", "link"] as const) {
  test(`cross-mount ${method} is EXDEV and never transfers or mutates data`, async () => {
    const root = createMemoryFuseFileSystem();
    const disk = createMemoryFuseFileSystem();
    await writeFuseFile(root, "/source", bytes);
    await writeFuseFile(disk, "/destination", encode("keep"));
    let calls = 0;
    const forbidden = async (): Promise<never> => { calls++; throw new Error("data transfer must not happen"); };
    const operations = { read: forbidden, write: forbidden, unlink: forbidden, rename: forbidden, link: forbidden };
    const fs = createMountFuseFileSystem([
      { path: "/", core: backend(operations, root), readOnly: false },
      { path: "/disk", core: backend(operations, disk), readOnly: false },
    ]);
    await assert.rejects((method === "rename" ? renameFusePath : linkFusePath)(fs, "source", "/disk/destination"), errno("EXDEV"));
    await assert.rejects((method === "rename" ? renameFusePath : linkFusePath)(fs, "source", "/disk/new"), errno("EXDEV"));
    assert.equal(calls, 0);
    assert.deepEqual(await readFuseFile(root, "/source"), bytes);
    assert.equal(decode(await readFuseFile(disk, "/destination")), "keep");
    await assert.rejects(statFusePath(disk, "/new"), errno("ENOENT"));
  });
}

test("same-mount copy failure reports the write error and preserves the partial bytes", async () => {
  const disk = createMemoryFuseFileSystem();
  await writeFuseFile(disk, "/source", bytes);
  const fs = createMountFuseFileSystem([{ path: "/", core: createMemoryFuseFileSystem(), readOnly: false }, { path: "/disk", core: backend({
    async write(ino, fh, offset, _data, options) {
      await disk.write!(ino, fh, offset, Uint8Array.of(99), options);
      throw new FsError("ENOSPC");
    },
  }, disk), readOnly: false }]);
  const result = await runCopy(fs, "/disk/source", "/disk/destination");
  assert.equal(result.exitCode, 1); assert.match(result.stderr, /ENOSPC/u);
  assert.deepEqual(await readFuseFile(disk, "/destination"), new Uint8Array([99]));
  assert.deepEqual(await readFuseFile(disk, "/source"), bytes);
});

test("retained reads propagate the backend errno object", async () => {
  const failure = new FsError("EACCES");
  const fs = createMountFuseFileSystem([
    { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
    { path: "/disk", core: backend({ read: async () => { throw failure; } }), readOnly: false },
  ]);
  await writeFuseFile(fs, "/disk/file", bytes);
  await assert.rejects(readFuseFile(fs, "disk/file"), (error: unknown) => {
    assert.equal(error, failure);
    return true;
  });
});

test("heterogeneous capability intersections do not disable a capable selected mount", async () => {
  const limited = createMemoryFuseFileSystem();
  await writeFuseFile(limited, "/file", bytes);
  const unsupported = backend({
    symlink: undefined, link: undefined, setattr: undefined, write: undefined,
    openSnapshot: undefined,
    open: async () => { throw new FsError("ENOTSUP"); },
  }, limited);
  const fs = createMountFuseFileSystem([
    { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
    { path: "/limited", core: unsupported, readOnly: false },
  ]);
  await writeFuseFile(fs, "/file", bytes);
  await symlinkFusePath(fs, "file", "/alias");
  assert.deepEqual(await readFuseFile(fs, "/alias"), bytes);
  await setattrFusePath(fs, "/file", { mode: 0o600 });
  for (const operation of [
    () => symlinkFusePath(fs, "file", "/limited/alias"),
    () => linkFusePath(fs, "/limited/file", "/limited/alias"),
    () => setattrFusePath(fs, "/limited/file", { mode: 0 }),
    () => setattrFusePath(fs, "/limited/file", {atimeNs:1_000_000n,mtimeNs:2_000_000n}),
    () => setattrFusePath(fs, "/limited/file", { size: 0n }),
    () => collectBytes(readFuseFileStream(fs, "/limited/file"), { maxBytes: 10 }),
    () => writeFuseFile(fs, "/limited/file", toByteSource(bytes)),
  ]) await assert.rejects(operation(), errno("ENOTSUP"));
  assert.deepEqual(await readFuseFile(limited, "/file"), bytes);
});

test("missing readlink fails closed on preexisting symlinks", async () => {
  const disk = createMemoryFuseFileSystem();
  await writeFuseFile(disk, "/target", bytes);
  await symlinkFusePath(disk, "/target", "/alias");
  const fs = createMountFuseFileSystem([
    { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
    { path: "/disk", core: backend({ readlink: async () => { throw new FsError("ENOTSUP"); } }, disk), readOnly: false },
  ]);
  await assert.rejects(readFuseFile(fs, "/disk/alias"), errno("ENOTSUP"));
  await assert.rejects(readlinkFusePath(fs, "/disk/alias"), errno("ENOTSUP"));
  assert.equal((await statFusePath(fs, "/disk/alias", { followFinal: false })).type, "symlink");
  await removeFusePath(fs, "/disk/alias");
  assert.deepEqual(await readFuseFile(disk, "/target"), bytes);
});

test("readonly routes refuse mutations before reaching writable backing methods", async () => {
  let calls = 0;
  const disk = backend({
    symlink: async () => { calls++; assert.fail("readonly symlink"); },
    create: async () => { calls++; assert.fail("readonly create"); },
  });
  const fs = createMountFuseFileSystem([{ path: "/", core: disk, readOnly: true }]);
  await assert.rejects(symlinkFusePath(fs, "target", "/alias"), { code: "EROFS" });
  await assert.rejects(writeFuseFile(fs, "/file", bytes), { code: "EROFS" });
  assert.equal(calls, 0);
});

test("read-only mounted backend cannot be mutated through the wrapper", async () => {
  const disk = createMemoryFuseFileSystem();
  await writeFuseFile(disk, "/file", bytes);
  const fs = createMountFuseFileSystem([
    { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
    { path: "/disk", core: disk, readOnly: true },
  ]);
  await assert.rejects(writeFuseFile(fs, "/disk/file", encode("mutated")), errno("EROFS"));
  await assert.rejects(removeFusePath(fs, "/disk/file"), errno("EROFS"));
  assert.deepEqual(await readFuseFile(fs, "/disk/file"), bytes);
});

const cancellableOperations: Record<string, (fs: FuseFileSystem, options: FsOptions) => Promise<unknown>> = {
  readFile: (fs, options) => readFuseFile(fs, "/disk/file", options),
  writeFile: (fs, options) => writeFuseFile(fs, "/disk/file", bytes, options),
  appendFile: (fs, options) => writeFuseFile(fs, "/disk/file", bytes, {...options, flag: "a"}),
  stat: (fs, options) => statFusePath(fs, "/disk/file", options),
  lstat: (fs, options) => statFusePath(fs, "/disk/file", { followFinal: false, ...options}),
  readdir: (fs, options) => readFuseDirectory(fs, "/disk", options),
  mkdir: (fs, options) => mkdirFusePath(fs, "/disk/new", { ...options, recursive: true }),
  rm: (fs, options) => removeFusePath(fs, "/disk/file", options),
  rename: (fs, options) => renameFusePath(fs, "/disk/file", "/disk/renamed", options),
  copyFile: (fs, options) => runCopy(fs, "/disk/file", "/disk/copy", options.signal),
  realpath: (fs, options) => realpathFusePath(fs, "/disk/file", options),
  access: (fs, options) => accessFusePath(fs, "/disk/file", 0, options),
  readlink: (fs, options) => readlinkFusePath(fs, "/disk/link", options),
  symlink: (fs, options) => symlinkFusePath(fs, "file", "/disk/new-link", options),
  link: (fs, options) => linkFusePath(fs, "/disk/file", "/disk/hardlink", options),
  chmod: (fs, options) => setattrFusePath(fs, "/disk/file", { mode: 0 }, options),
  utimes: (fs, options) => setattrFusePath(fs, "/disk/file", {atimeNs:1_000_000n,mtimeNs:2_000_000n}, options),
  truncate: (fs, options) => setattrFusePath(fs, "/disk/file", { size: 0n }, options),
  readStream: (fs, options) => collectBytes(readFuseFileStream(fs, "/disk/file", options), { maxBytes: 10 }),
  writeStream: (fs, options) => writeFuseFile(fs, "/disk/file", toByteSource(bytes), options),
};

for (const [method, operation] of Object.entries(cancellableOperations)) {
  test(`pre-aborted ${method} preserves abort identity without backend work`, async () => {
    let calls = 0;
    const root = backend({ getattr: async () => { calls++; throw new Error("must not inspect backend"); } });
    const fs = createMountFuseFileSystem([
      { path: "/", core: root, readOnly: false },
      { path: "/disk", core: createMemoryFuseFileSystem(), readOnly: false },
    ]);
    const signal = AbortSignal.abort(new Error("cancelled"));
    await assert.rejects(operation(fs, { signal }), (error: unknown) => error === signal.reason);
    assert.equal(calls, 0);
  });
}

test("resolution and streaming operations forward signals, ranges, flags and sources", async () => {
  const disk = createMemoryFuseFileSystem();
  await writeFuseFile(disk, "/file", bytes);
  const controller = new AbortController();
  const ranges: [bigint, number][] = [];
  let creation: { flag: string; mode?: number } | undefined;
  const fs = createMountFuseFileSystem([
    { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
    { path: "/disk", readOnly: false, core: backend({
      async read(ino, fh, offset, length, options) {
        assert.ok(options?.signal);
        assert.equal(options.signal.aborted, false);
        ranges.push([offset, length]);
        return disk.read(ino, fh, offset, length, options);
      },
      async create(parent, name, options) {
        assert.ok(options.signal);
        creation = options;
        return disk.create!(parent, name, options);
      },
    }, disk) },
  ]);
  const read = { signal: controller.signal, start: 1, endExclusive: 4, chunkSize: 2 };
  assert.deepEqual(await collectBytes(readFuseFileStream(fs, "/disk/file", read), { maxBytes: 3 }), bytes.slice(1, 4));
  assert.deepEqual(ranges, [[1n, 2], [3n, 1]]);
  await writeFuseFile(fs, "/disk/new", toByteSource(bytes), { signal: controller.signal, flag: "wx", mode: 0o600 });
  assert.equal(creation?.flag, "wx");
  assert.equal(creation?.mode, 0o600);
  assert.deepEqual(await readFuseFile(disk, "/new"), bytes);
});

test("read streams remain lazy and close their backend iterator on consumer return", async () => {
  const disk = createMemoryFuseFileSystem();
  await writeFuseFile(disk, "/file", bytes);
  let started = 0;
  let closed = 0;
  const fs = createMountFuseFileSystem([{ path: "/", core: createMemoryFuseFileSystem(), readOnly: false }, { path: "/disk", core: backend({
    async open(...args) { started++; return disk.open(...args); },
    async openSnapshot(...args) { started++; return disk.openSnapshot!(...args); },
    async release(...args) { closed++; return disk.release(...args); },
  }, disk), readOnly: false }]);
  const stream = readFuseFileStream(fs, "/disk/file");
  assert.equal(started, 0);
  for await (const chunk of stream) { assert.deepEqual(chunk, bytes); break; }
  assert.equal(started, 1);
  assert.equal(closed, 1);
});

test("midstream cancellation closes backend readers and preserves the signal reason", async () => {
  const disk = createMemoryFuseFileSystem();
  await writeFuseFile(disk, "/file", bytes);
  const controller = new AbortController();
  let closed = false;
  const fs = createMountFuseFileSystem([{ path: "/", core: createMemoryFuseFileSystem(), readOnly: false }, { path: "/disk", core: backend({
    async read(...args) { controller.abort(new Error("stop")); return disk.read(...args); },
    async release(...args) { closed = true; return disk.release(...args); },
  }, disk), readOnly: false }]);
  await assert.rejects(collectBytes(readFuseFileStream(fs, "/disk/file", { signal: controller.signal }), { maxBytes: 20 }), (error: unknown) => error === controller.signal.reason);
  assert.equal(closed, true);
});

test("streaming errors retain partial write behavior and the producer failure", async () => {
  const { fs, disk } = fixture();
  let closed = false;
  const failure = new Error("producer failed");
  const source = (async function* () {
    try { yield bytes; throw failure; } finally { closed = true; }
  })();
  await assert.rejects(writeFuseFile(fs, "/disk/partial", source), err => err === failure);
  assert.equal(closed, true);
  assert.deepEqual(await readFuseFile(disk, "/partial"), bytes);
  const badReader = createMountFuseFileSystem([{ path: "/", core: createMemoryFuseFileSystem(), readOnly: false }, { path: "/disk", core: backend({
    async read(...args) { if (args[2] > 0n) throw new FsError("EIO"); return disk.read(...args); },
  }, disk), readOnly: false }]);
  await assert.rejects(collectBytes(readFuseFileStream(badReader, "/disk/partial"), { maxBytes: 20 }), errno("EIO"));
});

test("unsupported streaming write rejects before consuming or modifying anything", async () => {
  const disk = createMemoryFuseFileSystem();
  await writeFuseFile(disk, "/file", bytes);
  let consumed = false;
  const source = (async function* () { consumed = true; yield encode("changed"); })();
  const fs = createMountFuseFileSystem([
    { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
    { path: "/disk", core: backend({ write: undefined }, disk), readOnly: false },
  ]);
  await assert.rejects(writeFuseFile(fs, "/disk/file", source), errno("ENOTSUP"));
  assert.equal(consumed, false);
  assert.deepEqual(await readFuseFile(disk, "/file"), bytes);
});

test("malformed directory names from a backend cannot forge global namespace entries", async () => {
  for (const name of ["", ".", "..", "../escape", "a/b", "bad\0"]) {
    const fs = createMountFuseFileSystem([
      { path: "/", core: backend({ readdir: async () => ({ entries: [{ name: encode(name), type: "file", nextOffset: 1n }], eof: true }) }), readOnly: false },
    ]);
    await assert.rejects(readFuseDirectory(fs, "/"), errno("EIO"));
  }
});

test("copyFile cannot read a hidden file beneath a synthetic mount ancestor", async () => {
  const root = createMemoryFuseFileSystem();
  await writeFuseFile(root, "/hidden", encode("private"));
  const fs = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/hidden/nested/store", core: createMemoryFuseFileSystem(), readOnly: false },
  ]);
  const copy = await runCopy(fs, "/hidden", "/leaked");
  assert.equal(copy.exitCode, 1); assert.match(copy.stderr, /directory/u);
  await assert.rejects(statFusePath(root, "/leaked"), errno("ENOENT"));
  assert.equal(decode(await readFuseFile(root, "/hidden")), "private");
});

test("ordinary native-style ENOENT errors still produce synthetic parents", async () => {
  const base = createMemoryFuseFileSystem();
  const root = backend({
    async lookup(...args) {
      try { return await base.lookup(...args); } catch {
        throw new FsError("ENOENT");
      }
    },
  }, base);
  const fs = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/parent/child", core: createMemoryFuseFileSystem(), readOnly: false },
  ]);
  assert.equal((await statFusePath(fs, "/parent")).type, "directory");
  assert.deepEqual(await directory(fs, "/parent"), [{ name: "child", type: "directory" }]);
});

test("cancellation during metadata resolution prevents the next backend operation", async () => {
  const disk = createMemoryFuseFileSystem();
  await writeFuseFile(disk, "/file", bytes);
  const controller = new AbortController();
  let lookups = 0;
  let writes = 0;
  const fs = createMountFuseFileSystem([{ path: "/", core: createMemoryFuseFileSystem(), readOnly: false }, { path: "/disk", core: backend({
    async lookup(...args) {
      const entry = await disk.lookup(...args);
      lookups++;
      controller.abort(new Error("cancel during resolution"));
      return entry;
    },
    async write() { writes++; assert.fail("aborted writer"); },
  }, disk), readOnly: false }]);
  await assert.rejects(writeFuseFile(fs, "/disk/file", bytes, { signal: controller.signal }), (error: unknown) => error === controller.signal.reason);
  assert.equal(lookups, 1);
  assert.equal(writes, 0);
  assert.deepEqual(await readFuseFile(disk, "/file"), bytes);
});

test("backend metadata cannot complete successfully after aborting its supplied signal", async () => {
  const controller = new AbortController();
  const base = createMemoryFuseFileSystem();
  const fs = createMountFuseFileSystem([{ path: "/", core: backend({
    async getattr(...args) {
      const stat = await base.getattr(...args);
      controller.abort(new Error("late abort"));
      return stat;
    },
  }, base), readOnly: false }]);
  await assert.rejects(statFusePath(fs, "/", { signal: controller.signal }), (error: unknown) => error === controller.signal.reason);
});

test("all path dispatchers reject intermediate escape links before touching another backend", async () => {
  const { root, disk } = fixture();
  const sibling = createMemoryFuseFileSystem();
  await symlinkFusePath(disk, "/../sibling", "/escape");
  await writeFuseFile(disk, "/source", bytes);
  await writeFuseFile(sibling, "/victim", bytes);
  const fs = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/disk", core: disk, readOnly: false },
    { path: "/sibling", core: sibling, readOnly: false },
  ]);
  const path = "/disk/escape/victim";
  for (const operation of [
    () => readFuseFile(fs, path), () => writeFuseFile(fs, path, bytes), () => writeFuseFile(fs, path, bytes, { flag: "a" }),
    () => statFusePath(fs, path), () => statFusePath(fs, path, { followFinal: false }), () => readFuseDirectory(fs, path),
    () => mkdirFusePath(fs, path), () => mkdirFusePath(fs, path, { recursive: true }), () => removeFusePath(fs, path, { recursive: true }),
    () => renameFusePath(fs, path, "/disk/new"), () => renameFusePath(fs, "/disk/source", path),
    () => realpathFusePath(fs, path), () => accessFusePath(fs, path), () => readlinkFusePath(fs, path),
    () => symlinkFusePath(fs, "target", path), () => linkFusePath(fs, path, "/disk/new"), () => linkFusePath(fs, "/disk/source", path),
    () => setattrFusePath(fs, path, { mode: 0 }), () => setattrFusePath(fs, path, {atimeNs:1_000_000n,mtimeNs:2_000_000n}), () => setattrFusePath(fs, path, { size: 0n }),
    () => collectBytes(readFuseFileStream(fs, path), { maxBytes: 10 }), () => writeFuseFile(fs, path, toByteSource(bytes)),
  ]) await assert.rejects(operation(), errno("EACCES"));
  for (const [source, target] of [[path, "/disk/new"], ["/disk/source", path]] as const) {
    const copy = await runCopy(fs, source, target);
    assert.equal(copy.exitCode, 1);
    assert.match(copy.stderr, /EACCES/u);
  }
  assert.deepEqual(await readFuseFile(sibling, "/victim"), bytes);
  assert.deepEqual(await readFuseFile(disk, "/source"), bytes);
  await assert.rejects(statFusePath(disk, "/new"), errno("ENOENT"));
});

test("permissions on traversed backing directories cannot be bypassed by dotdot or mounts", async () => {
  const root = createMemoryFuseFileSystem();
  await mkdirFusePath(root, "/private", { mode: 0o600 });
  const fs = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/private/store", core: createMemoryFuseFileSystem(), readOnly: false },
  ]);
  await assert.rejects(statFusePath(fs, "/private/store"), errno("EACCES"));
  await assert.rejects(statFusePath(fs, "/private/.."), errno("EACCES"));
  assert.equal((await statFusePath(fs, "/private")).type, "directory");
});

test("recursive mkdir follows a retained directory link within the selected mount", async () => {
  const { fs, disk } = fixture();
  await mkdirFusePath(disk, "/actual/deep", { recursive: true });
  await symlinkFusePath(disk, "/actual/deep", "/alias");
  await mkdirFusePath(fs, "/disk/alias/../new/child/", { recursive: true, mode: 0o750 });
  assert.equal((await statFusePath(disk, "/actual/new")).type, "directory");
  await mkdirFusePath(fs, "/disk/alias/../new/child/", { recursive: true, mode: 0o750 });
  assert.equal((await statFusePath(disk, "/actual/new/child")).mode! & 0o777, 0o750);
  await assert.rejects(statFusePath(disk, "/new"), errno("ENOENT"));
});

test("same-backend hardlinked symlink targets are resolved at their new parent", async () => {
  const { fs, disk } = fixture();
  await mkdirFusePath(disk, "/one");
  await mkdirFusePath(disk, "/two");
  await writeFuseFile(disk, "/one/target", encode("one"));
  await writeFuseFile(disk, "/two/target", encode("two"));
  await symlinkFusePath(fs, "target", "/disk/one/link");
  await linkFusePath(fs, "/disk/one/link", "/disk/two/link");
  assert.equal((await statFusePath(fs, "/disk/two/link", { followFinal: false })).type, "symlink");
  assert.equal(decode(await readFuseFile(fs, "/disk/two/link")), "two");
});

test("nested filesystem wrappers compose as backends without losing mount-local absolute targets", async () => {
  const innerRoot = createMemoryFuseFileSystem();
  const innerDisk = createMemoryFuseFileSystem();
  const inner = createMountFuseFileSystem([
    { path: "/", core: innerRoot, readOnly: false },
    { path: "/inner", core: innerDisk, readOnly: false },
  ]);
  const outer = createMountFuseFileSystem([
    { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
    { path: "/outer", core: inner, readOnly: false },
  ]);
  await writeFuseFile(outer, "/outer/inner/file", bytes);
  assert.deepEqual(await readFuseFile(innerDisk, "/file"), bytes);
  assert.deepEqual(await directory(outer, "/outer"), [{ name: "inner", type: "directory" }]);
  await symlinkFusePath(outer, "/file", "/outer/inner/alias");
  assert.deepEqual(await readFuseFile(outer, "/outer/inner/alias"), bytes);
  assert.equal(await realpathFusePath(outer, "/outer/inner/alias"), "/outer/inner/file");
  await assert.rejects(renameFusePath(outer, "/outer/inner/file", "/outer/file"), errno("EXDEV"));
  await symlinkFusePath(outer, "..", "/outer/inner/escape");
  await assert.rejects(statFusePath(outer, "/outer/inner/escape"), errno("EACCES"));
  await assert.rejects(removeFusePath(outer, "/outer/inner", { recursive: true }), errno("EBUSY"));
  const rootWrapper = createMountFuseFileSystem([{ path: "/", core: inner, readOnly: false }]);
  assert.deepEqual(await readFuseFile(rootWrapper, "/inner/alias"), bytes);
  const replacement = createMemoryFuseFileSystem();
  const overmounted = createMountFuseFileSystem([
    { path: "/", core: inner, readOnly: false },
    { path: "/inner", core: replacement, readOnly: false },
  ]);
  assert.deepEqual(await readFuseDirectory(overmounted, "/inner"), []);
  assert.deepEqual(await readFuseFile(innerDisk, "/file"), bytes);
  const aliases = createMountFuseFileSystem([
    { path: "/", core: inner, readOnly: false },
    { path: "/alias", core: innerDisk, readOnly: false },
  ]);
  assert.deepEqual(await statFusePath(aliases, "/inner/file"), await statFusePath(aliases, "/alias/file"));
  assert.match((await runCopy(aliases, "/inner/file", "/alias/file")).stderr, /same file/u);
  assert.deepEqual(await readFuseFile(innerDisk, "/file"), bytes);
});

test("cross-device mutations preserve read-only and device-boundary errors", async () => {
  const root = createMemoryFuseFileSystem();
  const disk = createMemoryFuseFileSystem();
  await writeFuseFile(root, "/source", bytes);
  await writeFuseFile(disk, "/source", bytes);
  const fs = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/disk", core: disk, readOnly: true },
  ]);
  for (const method of ["rename", "link"] as const) {
    await assert.rejects((method === "rename" ? renameFusePath : linkFusePath)(fs, "/source", "/disk/new"), errno("EROFS"));
    await assert.rejects((method === "rename" ? renameFusePath : linkFusePath)(fs, "/disk/source", "/new"), errno(method === "rename" ? "EROFS" : "EXDEV"));
  }
  assert.deepEqual(await readFuseFile(root, "/source"), bytes);
  assert.deepEqual(await readFuseFile(disk, "/source"), bytes);
  assert.match((await runCopy(fs, "/source", "/disk/new")).stderr, /EROFS/u);
  assert.equal((await runCopy(fs, "/disk/source", "/new")).exitCode, 0);
  assert.deepEqual(await readFuseFile(root, "/new"), bytes);
});

test("same-device backend rename failure preserves source and the original error cause", async () => {
  const disk = createMemoryFuseFileSystem();
  await writeFuseFile(disk, "/source", bytes);
  const failure = new FsError("EACCES", { path: "/source", dest: "/destination", syscall: "native-rename" });
  const fs = createMountFuseFileSystem([{ path: "/", core: createMemoryFuseFileSystem(), readOnly: false }, { path: "/disk", core: backend({
    rename: async () => { throw failure; },
  }, disk), readOnly: false }]);
  await assert.rejects(renameFusePath(fs, "/disk/source", "disk/destination"), {
    code: "EACCES", syscall: "native-rename", path: "/disk/source", dest: "/disk/destination", cause: failure,
  });
  assert.deepEqual(await readFuseFile(disk, "/source"), bytes);
  await assert.rejects(statFusePath(disk, "/destination"), errno("ENOENT"));
});

test("many sibling and nested mounts retain routing and listing consistency under concurrent work", async () => {
  const mounts: Record<string, FuseFileSystem> = {};
  for (let index = 0; index < 32; index++) {
    mounts[`/store${index}`] = createMemoryFuseFileSystem();
    mounts[`/store${index}/nested/deep`] = createMemoryFuseFileSystem();
  }
  const root = createMemoryFuseFileSystem();
  const fs = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false },...Object.entries(mounts).map(([path, core]) => ({path, core, readOnly: false }))]);
  await Promise.all(Object.entries(mounts).map(async ([path, disk], index) => {
    const content = encode(`${index}:${path}`);
    await writeFuseFile(fs, `${path}/value`, content);
    await renameFusePath(fs, `${path}/value`, `${path}/renamed`);
    assert.equal((await runCopy(fs, `${path}/renamed`, `${path}/copied`)).exitCode, 0);
    assert.deepEqual(await readFuseFile(disk, "/renamed"), content);
    assert.deepEqual(await readFuseFile(fs, `${path}/copied`), content);
    await removeFusePath(fs, `${path}/copied`);
    for (const entry of await directory(fs, path)) assert.equal((await statFusePath(fs, `${path}/${entry.name}`, { followFinal: false })).type, entry.type);
  }));
  assert.equal((await directory(fs, "/")).length, 32);
  assert.deepEqual(await directory(root, "/"), []);
});
