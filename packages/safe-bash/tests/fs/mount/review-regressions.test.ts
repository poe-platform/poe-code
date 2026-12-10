import { realpathFusePath } from "@poe-code/safe-fs/runtime-core";
import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, readFuseFileStream, readlinkFusePath, removeFusePath, renameFusePath, statFusePath, symlinkFusePath, type FileStat, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../../src/contracts/errors.js";

import { collectBytes } from "../../../src/contracts/io.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const errno = (code: string) => (error: unknown): boolean => error instanceof FsError && error.code === code;

function snapshot(filesystems: readonly FuseFileSystem[]): unknown {
  return filesystems.map((filesystem) => {
    const root: unknown = Reflect.get(filesystem, "root");
    assert.ok(root && typeof root === "object");
    const copied = new Map<object, object>();
    const copyNode = (source: object): object => {
      const existing = copied.get(source);
      if (existing) return existing;
      const type: unknown = Reflect.get(source, "type");
      const node = { ...source, type };
      copied.set(source, node);
      if (type !== "directory") return node;
      // Metadata reads may populate derived link-count caches. Compare every
      // other field, including revisions, timestamps, entries and file bytes.
      Reflect.deleteProperty(node, "cachedNlink");
      Reflect.deleteProperty(node, "cachedNlinkRev");
      // Normalize the collection protocol before cloning; custom map prototypes
      // do not survive structuredClone. Preserve every node field and alias.
      const sourceEntries = Reflect.get(source, "entries") as Map<string, unknown>;
      assert.equal(typeof sourceEntries?.[Symbol.iterator], "function");
      const entries = new Map<string, object>();
      Reflect.set(node, "entries", entries);
      for (const [name, child] of sourceEntries) {
        assert.ok(child && typeof child === "object");
        entries.set(name, copyNode(child));
      }
      assert.equal(entries.size, sourceEntries.size);
      return node;
    };
    return structuredClone({ root: copyNode(root), nextInode: Reflect.get(filesystem, "nextInode") });
  });
}

for (const [target, path] of [
  ["../b", "/a/new/../escape/created"],
  ["new/../../b", "/a/escape/created"],
  ["../b", "//a/new/../escape/created/"],
  ["new/../../b", "//a/escape/created/"],
] as const) {
  test(`review: recursive mkdir preflights ${path} -> ${target} without any backend changes`, async () => {
    const root = createMemoryFuseFileSystem();
    const first = createMemoryFuseFileSystem();
    const second = createMemoryFuseFileSystem();
    await first.symlink(target, "/escape");
    await writeFuseFile(second, "/untouched", encode("data"));
    const fs = createMountFuseFileSystem([{path:'/',core:root,readOnly:false},{path:"/a",core:first,readOnly:false},{path:"/b",core:second,readOnly:false}]);
    const before = snapshot([root, first, second]);
    await assert.rejects(mkdirFusePath(fs, path, { recursive: true }), errno("EACCES"));
    assert.deepEqual(snapshot([root, first, second]), before);
  });
}

test("review: recursive mkdir rejects a later nested boundary without creating earlier prefixes", async () => {
  const root = createMemoryFuseFileSystem();
  const first = createMemoryFuseFileSystem();
  const nested = createMemoryFuseFileSystem();
  await symlinkFusePath(first, "nested", "/escape");
  const fs = createMountFuseFileSystem([{path:'/',core:root,readOnly:false},{path:"/a",core:first,readOnly:false},{path:"/a/nested",core:nested,readOnly:false}]);
  const before = snapshot([root, first, nested]);
  await assert.rejects(mkdirFusePath(fs, "/a/new/../escape/created", { recursive: true }), errno("EACCES"));
  assert.deepEqual(snapshot([root, first, nested]), before);
});

test("review: unary errors never expose backend-local dest or messages", async () => {
  const base = createMemoryFuseFileSystem();
  await writeFuseFile(base, "/file", encode("data"));
  const failure = new FsError("EACCES", { path: "/private-source", dest: "/private-destination" });
  const backend = new Proxy(base, {
    get(target, key) {
      if (key === "readFile") return async () => { throw failure; };
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const fs = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/public",core:backend,readOnly:false}]);
  await assert.rejects(readFuseFile(fs, "/public/file"), (error: unknown) => {
    assert.ok(error instanceof FsError);
    assert.equal(error.path, "/public/file");
    assert.equal(error.syscall, "readFile");
    assert.equal(error.dest, undefined);
    assert.equal(error.cause, failure);
    assert.doesNotMatch(error.message, /private-source|private-destination/);
    return true;
  });
});

function fields<Value extends object>(value: Value, prototype: boolean): Value {
  const descriptors = Object.fromEntries(Object.entries(value).map(([name, field]) => [name, {
    get: () => field,
    enumerable: false,
    configurable: false,
  }]));
  return prototype ? Object.create(Object.create(null, descriptors)) as Value
    : Object.create(null, descriptors) as Value;
}

for (const prototype of [false, true]) {
  test(`review: snapshots retain named metadata from ${prototype ? "prototype getters" : "nonenumerable own getters"}`, async () => {
    const base = createMemoryFuseFileSystem();
    await writeFuseFile(base, "/file", encode("data"));
    const file: FileStat = {
      type: "file", size: 4, mode: 0o100640, mtimeMs: 101, atimeMs: 102, ctimeMs: 103,
      birthtimeMs: 0, ino: 11, dev: 12, nlink: 2, uid: 0, gid: 0,
    };
    const backend = new Proxy(base, {
      get(target, key) {
        if (key === "lstat") return async (path: string) => fields(path === "/file" ? file : await statFusePath(base, path, {followFinal:false}), prototype);
        if (key === "readdir") return async () => [fields({ name: "file", type: "file" as const }, prototype)];
        const value: unknown = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const fs = createMountFuseFileSystem([{path:'/',core:backend,readOnly:false}]);
    assert.deepEqual(await statFusePath(fs, "/file"), file);
    assert.deepEqual(await statFusePath(fs, "/file", {followFinal:false}), file);
    assert.deepEqual(await readFuseDirectory(fs, "/"), [{ name: "file", type: "file" }]);
    const result = await statFusePath(fs, "/file");
    assert.notEqual(result, file);
    assert.equal(Object.hasOwn(result, "uid"), true);
    assert.equal(Object.hasOwn(result, "birthtimeMs"), true);
  });
}

for (const prefix of ["", "/outer"]) {
  test(`review: opaque ReadOnly(innerMount) at ${prefix || "/"} fails closed on ambiguous or forbidden symlinks`, async () => {
    const root = createMemoryFuseFileSystem();
    const first = createMemoryFuseFileSystem();
    const second = createMemoryFuseFileSystem();
    const nested = createMemoryFuseFileSystem();
    await writeFuseFile(root, "/value", encode("root-private"));
    await writeFuseFile(root, "/missing", encode("root-dangling-trap"));
    await mkdirFusePath(root, "/nested");
    await writeFuseFile(root, "/nested/value", encode("root-nested-trap"));
    await symlinkFusePath(root, "/value", "/root-link");
    await writeFuseFile(first, "/value", encode("first"));
    await writeFuseFile(second, "/value", encode("second"));
    await writeFuseFile(nested, "/value", encode("nested"));
    await symlinkFusePath(first, "/value", "/absolute");
    await symlinkFusePath(first, "value", "/relative");
    await symlinkFusePath(first, "/missing", "/dangling");
    await symlinkFusePath(first, ".", "/here");
    await symlinkFusePath(first, "../b/value", "/escape");
    await symlinkFusePath(first, "/nested/value", "/nested-link");
    const inner = createMountFuseFileSystem([{path:'/',core:root,readOnly:false},{path:"/a",core:first,readOnly:false},{path:"/b",core:second,readOnly:false},{path:"/a/nested",core:nested,readOnly:false}]);
    const readonly = createReadOnlyFuseFileSystem(inner);
    const fs = prefix ? createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:prefix,core:readonly,readOnly:false}])
      : createMountFuseFileSystem([{path:'/',core:readonly,readOnly:false}]);
    assert.deepEqual(await readFuseFile(fs, `${prefix}/a/value`), encode("first"));
    assert.deepEqual(await readFuseFile(fs, `${prefix}/a/relative`), encode("first"));
    assert.deepEqual(await readFuseFile(fs, `${prefix}/root-link`), encode("root-private"));
    assert.deepEqual(await readFuseFile(fs, `${prefix}/a/nested/value`), encode("nested"));
    assert.deepEqual(await readFuseFile(fs, `${prefix}/b/value`), encode("second"));
    assert.equal(await readlinkFusePath(fs, `${prefix}/a/absolute`), "/value");
    assert.equal((await statFusePath(fs, `${prefix}/a/dangling`, {followFinal:false})).type, "symlink");
    const before = snapshot([root, first, second, nested]);
    for (const operation of [
      () => readFuseFile(fs, `${prefix}/a/absolute`),
      () => statFusePath(fs, `${prefix}/a/absolute`),
      () => realpathFusePath(fs, `${prefix}/a/absolute`),
      () => collectBytes(readFuseFileStream(fs, `${prefix}/a/absolute`), { maxBytes: 100 }),
    ]) await assert.rejects(operation(), errno("ENOTSUP"));
    await assert.rejects(readFuseFile(fs, `${prefix}/a/dangling`), errno("ENOENT"));
    for (const path of [
      "/a/escape", "/a/nested-link", "/a/here/nested/value", "/a/here/../b/value",
      "/a/here/nested/../value", "/a/here/../a/value",
    ]) {
      await assert.rejects(readFuseFile(fs, `${prefix}${path}`), errno("EACCES"));
    }
    for (const operation of [
      () => statFusePath(fs, `${prefix}/a/here/nested`, {followFinal:false}),
      () => removeFusePath(fs, `${prefix}/a/here/nested`, { recursive: true }),
      () => readlinkFusePath(fs, `${prefix}/a/here/nested`),
      () => renameFusePath(fs, `${prefix}/a/here/nested`, `${prefix}/a/new`),
      () => renameFusePath(fs, `${prefix}/a/value`, `${prefix}/a/here/nested`),
      () => symlinkFusePath(fs, "value", `${prefix}/a/here/nested`),
    ]) await assert.rejects(operation(), errno("EACCES"));
    assert.deepEqual(snapshot([root, first, second, nested]), before);
  });
}

test("review: symlink verification preserves no-follow final entry operations through a directory link", async () => {
  const base = createMemoryFuseFileSystem();
  await mkdirFusePath(base, "/dir");
  await writeFuseFile(base, "/dir/file", encode("data"));
  await symlinkFusePath(base, "file", "/dir/link");
  await symlinkFusePath(base, "dir", "/alias");
  const fs = createMountFuseFileSystem([{path:'/',core:base,readOnly:false}]);
  assert.equal((await statFusePath(fs, "/alias/link", {followFinal:false})).type, "symlink");
  assert.equal(await readlinkFusePath(fs, "/alias/link"), "file");
  await symlinkFusePath(fs, "file", "/alias/new");
  await renameFusePath(fs, "/alias/new", "/alias/moved");
  await linkFusePath(fs, "/alias/link", "/alias/hardlink");
  assert.equal((await statFusePath(fs, "/alias/hardlink", {followFinal:false})).type, "symlink");
  await removeFusePath(fs, "/alias/moved");
  assert.deepEqual(await readFuseFile(fs, "/alias/link"), encode("data"));
});

test("review: recursive mkdir replays a complete plan in order across explicit mount paths", async () => {
  const root = createMemoryFuseFileSystem();
  const first = createMemoryFuseFileSystem();
  const second = createMemoryFuseFileSystem();
  const fs = createMountFuseFileSystem([{path:'/',core:root,readOnly:false},{path:"/a",core:first,readOnly:false},{path:"/b",core:second,readOnly:false}]);
  await mkdirFusePath(fs, "/a/new/deep/../../new/../..//b/new/deep", { recursive: true, mode: 0o750 });
  assert.equal((await statFusePath(first, "/new/deep")).mode & 0o777, 0o750);
  assert.equal((await statFusePath(second, "/new/deep")).mode & 0o777, 0o750);
});

test("review: recursive mkdir execution failures retain documented partial-creation behavior", async () => {
  const base = createMemoryFuseFileSystem();
  let calls = 0;
  const backend = new Proxy(base, {
    get(target, key) {
      if (key === "mkdir") return async (path: string) => {
        if (++calls === 2) throw new FsError("ENOSPC");
        await mkdirFusePath(base, path);
      };
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const fs = createMountFuseFileSystem([{path:'/',core:backend,readOnly:false}]);
  await assert.rejects(mkdirFusePath(fs, "/one/two/three", { recursive: true }), errno("ENOSPC"));
  assert.equal((await statFusePath(base, "/one")).type, "directory");
  await assert.rejects(statFusePath(base, "/one/two"), errno("ENOENT"));
  assert.equal(calls, 2);
});

test("review: an inconsistent backend realpath cannot redirect a symlink read", async () => {
  const base = createMemoryFuseFileSystem();
  await writeFuseFile(base, "/target", encode("data"));
  await symlinkFusePath(base, "target", "/link");
  let reads = 0;
  const backend = new Proxy(base, {
    get(target, key) {
      if (key === "realpath") return async () => "/elsewhere";
      if (key === "readFile") return async () => { reads++; return encode("should not read"); };
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const fs = createMountFuseFileSystem([{path:'/',core:backend,readOnly:false}]);
  await assert.rejects(readFuseFile(fs, "/link"), errno("ENOTSUP"));
  assert.equal(reads, 0);
});

test("review: metadata snapshots omit absent optional fields rather than inventing undefined properties", async () => {
  const base = createMemoryFuseFileSystem();
  const stat: FileStat = { type: "directory", size: 0, mode: 0o40755, mtimeMs: 1, atimeMs: 2, ctimeMs: 3 };
  const backend = new Proxy(base, {
    get(target, key) {
      if (key === "lstat") return async () => fields(stat, true);
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const fs = createMountFuseFileSystem([{path:'/',core:backend,readOnly:false}]);
  const result = await statFusePath(fs, "/");
  assert.deepEqual(result, stat);
  for (const field of ["birthtimeMs", "ino", "dev", "nlink", "uid", "gid"]) assert.equal(Object.hasOwn(result, field), false);
});

test("review: conservative dangling-target denials do not mutate metadata or consume streams", async () => {
  const base = createMemoryFuseFileSystem();
  await writeFuseFile(base, "/source", encode("data"));
  await symlinkFusePath(base, "/missing", "/dangling");
  const fs = createMountFuseFileSystem([{path:'/',core:base,readOnly:false}]);
  let consumed = false;
  const source = (async function* () { consumed = true; yield encode("data"); })();
  const before = snapshot([base]);
  for (const operation of [
    () => writeFuseFile(fs, "/dangling", encode("data")),
    () => writeFuseFile(fs, "/dangling", encode("data"), {flag:'a'}),
    () => writeFuseFile(fs, "/dangling", source),
    () => fs.copyFile("/source", "/dangling"),
    () => mkdirFusePath(fs, "/dangling/deep", { recursive: true }),
  ]) await assert.rejects(operation(), errno("ENOENT"));
  assert.equal(consumed, false);
  assert.deepEqual(snapshot([base]), before);
});
