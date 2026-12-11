import { runCopy, wrapped } from "./identity-authority-review/implementation/support.js";
import { realpathFusePath } from "@poe-code/safe-fs/runtime-core";
import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, readFuseFileStream, readlinkFusePath, removeFusePath, renameFusePath, statFusePath, symlinkFusePath, type FuseStat, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../../src/contracts/errors.js";

import { collectBytes } from "../../../src/contracts/io.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const errno = (code: string) => (error: unknown): boolean => error instanceof FsError && error.code === code;

async function snapshot(filesystems: readonly FuseFileSystem[], phase: "before" | "after") {
  return Promise.all(filesystems.map(async fs => {
    async function visit(path: string): Promise<unknown> {
      const stat = await statFusePath(fs, path, { followFinal: false });
      if (stat.type === "directory") {
        const children: unknown[] = [];
        for (const entry of await readFuseDirectory(fs, path)) {
          const name = new TextDecoder("utf-8", { fatal: true }).decode(entry.name);
          children.push([entry.name, await visit(path === "/" ? "/" + name : path + "/" + name)]);
        }
        return { stat, children };
      }
      if (stat.type === "symlink") return { stat, target: await readlinkFusePath(fs, path) };
      const bytes = await readFuseFile(fs, path);
      // Reading bytes updates atime. Compare metadata immediately after the baseline
      // read with metadata immediately before verification reads the bytes again.
      return { stat: phase === "before" ? await statFusePath(fs, path) : stat, bytes };
    }
    return visit("/");
  }));
}

for (const [target, path, code] of [
  ["../b", "/a/new/../escape/created", "EACCES"],
  ["new/../../b", "/a/escape/created", "ENOTDIR"],
  ["../b", "//a/new/../escape/created/", "EACCES"],
  ["new/../../b", "//a/escape/created/", "ENOTDIR"],
] as const) {
  test(`review: recursive mkdir preflights ${path} -> ${target} without any backend changes`, async () => {
    const root = createMemoryFuseFileSystem();
    const first = createMemoryFuseFileSystem();
    const second = createMemoryFuseFileSystem();
    await symlinkFusePath(first, target, "/escape");
    await writeFuseFile(second, "/untouched", encode("data"));
    const fs = createMountFuseFileSystem([
      { path: "/", core: root, readOnly: false },
      { path: "/a", core: first, readOnly: false },
      { path: "/b", core: second, readOnly: false },
    ]);
    const before = await snapshot([root, first, second], "before");
    await assert.rejects(mkdirFusePath(fs, path, { recursive: true }), errno(code));
    assert.deepEqual(await snapshot([root, first, second], "after"), before);
  });
}

test("review: recursive mkdir rejects a later nested boundary without creating earlier prefixes", async () => {
  const root = createMemoryFuseFileSystem();
  const first = createMemoryFuseFileSystem();
  const nested = createMemoryFuseFileSystem();
  await symlinkFusePath(first, "nested", "/escape");
  const fs = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/a", core: first, readOnly: false },
    { path: "/a/nested", core: nested, readOnly: false },
  ]);
  const before = await snapshot([root, first, nested], "before");
  await assert.rejects(mkdirFusePath(fs, "/a/new/../escape/created", { recursive: true }), errno("EACCES"));
  assert.deepEqual(await snapshot([root, first, nested], "after"), before);
});

test("review: retained read failure preserves its cause and reports the read error to cp", async () => {
  const base = createMemoryFuseFileSystem();
  await writeFuseFile(base, "/file", encode("data"));
  const cause = new Error("private backend detail");
  const failure = new FsError("EACCES", { syscall: "read", cause });
  const backend = wrapped(base, { async read() { throw failure; } });
  const fs = createMountFuseFileSystem([
    { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
    { path: "/public", core: backend, readOnly: false },
  ]);
  await assert.rejects(readFuseFile(fs, "/public/file"), (error: unknown) => {
    assert.equal(error, failure);
    assert.equal(failure.cause, cause);
    return true;
  });
  const copied = await runCopy(fs, "/public/file", "/target");
  assert.equal(copied.exitCode, 1);
  assert.equal(copied.stderr, "cp: EACCES: permission denied, read\n");
  assert.doesNotMatch(copied.stderr, /private backend detail/u);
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
    const file: FuseStat = {
      type: "file", size: 4n, mode: 0o100640, mtimeNs: 101n, atimeNs: 102n, ctimeNs: 103n,
      birthtimeNs: 0n, ino: 11n, dev: 12n, nlink: 2n, uid: 0, gid: 0,
    };
    const backend = wrapped(base, {
      async lookup(...args) {
        const entry = await base.lookup(...args);
        return { ...entry, attr: fields(file, prototype) };
      },
      async readdir(...args) {
        const page = await base.readdir(...args);
        return { ...page, entries: page.entries.map(entry => fields(entry, prototype)) };
      },
    });
    const fs = createMountFuseFileSystem([{ path: "/", core: backend, readOnly: false }]);
    for (const followFinal of [true, false]) {
      const result = await statFusePath(fs, "/file", { followFinal });
      assert.notEqual(result, file);
      assert.deepEqual(result, { ...file, conditionalRemoval: false, treeRemoval: false, recursiveRemoval: false });
    }
    const entries = await readFuseDirectory(fs, "/");
    assert.deepEqual(entries.map(({ name, type }) => ({ name, type })), [{ name: encode("file"), type: "file" }]);
  });
}

for (const prefix of ["", "/outer"]) {
  test(`review: ReadOnly(innerMount) at ${prefix || "/"} resolves scoped symlinks and denies mount escapes`, async () => {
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
    const inner = createMountFuseFileSystem([
      { path: "/", core: root, readOnly: false },
      { path: "/a", core: first, readOnly: false },
      { path: "/b", core: second, readOnly: false },
      { path: "/a/nested", core: nested, readOnly: false },
    ]);
    const readonly = createReadOnlyFuseFileSystem(inner);
    const fs = prefix ? createMountFuseFileSystem([{ path: "/", core: createMemoryFuseFileSystem(), readOnly: false }, { path:prefix, core: readonly, readOnly: false }])
      : createMountFuseFileSystem([{ path: "/", core: readonly, readOnly: false }]);
    assert.deepEqual(await readFuseFile(fs, `${prefix}/a/value`), encode("first"));
    assert.deepEqual(await readFuseFile(fs, `${prefix}/a/relative`), encode("first"));
    assert.deepEqual(await readFuseFile(fs, `${prefix}/root-link`), encode("root-private"));
    assert.deepEqual(await readFuseFile(fs, `${prefix}/a/nested/value`), encode("nested"));
    assert.deepEqual(await readFuseFile(fs, `${prefix}/b/value`), encode("second"));
    assert.equal(await readlinkFusePath(fs, `${prefix}/a/absolute`), "/value");
    assert.equal((await statFusePath(fs, `${prefix}/a/dangling`, { followFinal: false })).type, "symlink");
    assert.deepEqual(await readFuseFile(fs, `${prefix}/a/absolute`), encode("first"));
    assert.equal((await statFusePath(fs, `${prefix}/a/absolute`)).type, "file");
    assert.equal(await realpathFusePath(fs, `${prefix}/a/absolute`), `${prefix}/a/value`);
    assert.deepEqual(await collectBytes(readFuseFileStream(fs, `${prefix}/a/absolute`), { maxBytes: 100 }), encode("first"));
    const before = await snapshot([root, first, second, nested], "before");
    await assert.rejects(readFuseFile(fs, `${prefix}/a/dangling`), errno("ENOENT"));
    for (const path of [
      "/a/escape", "/a/nested-link", "/a/here/nested/value", "/a/here/../b/value",
      "/a/here/nested/../value", "/a/here/../a/value",
    ]) {
      await assert.rejects(readFuseFile(fs, `${prefix}${path}`), errno("EACCES"));
    }
    for (const [code, operation] of [
      ["EACCES", () => statFusePath(fs, `${prefix}/a/here/nested`, { followFinal: false })],
      ["EROFS", () => removeFusePath(fs, `${prefix}/a/here/nested`, { recursive: true })],
      ["EACCES", () => readlinkFusePath(fs, `${prefix}/a/here/nested`)],
      ["EACCES", () => renameFusePath(fs, `${prefix}/a/here/nested`, `${prefix}/a/new`)],
      ["EACCES", () => renameFusePath(fs, `${prefix}/a/value`, `${prefix}/a/here/nested`)],
      ["EROFS", () => symlinkFusePath(fs, "value", `${prefix}/a/here/nested`)],
    ] as const) await assert.rejects(operation(), errno(code));
    assert.deepEqual(await snapshot([root, first, second, nested], "after"), before);
  });
}

test("review: symlink verification preserves no-follow final entry operations through a directory link", async () => {
  const base = createMemoryFuseFileSystem();
  await mkdirFusePath(base, "/dir");
  await writeFuseFile(base, "/dir/file", encode("data"));
  await symlinkFusePath(base, "file", "/dir/link");
  await symlinkFusePath(base, "dir", "/alias");
  const fs = createMountFuseFileSystem([{ path: "/", core: base, readOnly: false }]);
  assert.equal((await statFusePath(fs, "/alias/link", { followFinal: false })).type, "symlink");
  assert.equal(await readlinkFusePath(fs, "/alias/link"), "file");
  await symlinkFusePath(fs, "file", "/alias/new");
  await renameFusePath(fs, "/alias/new", "/alias/moved");
  await linkFusePath(fs, "/alias/link", "/alias/hardlink");
  assert.equal((await statFusePath(fs, "/alias/hardlink", { followFinal: false })).type, "symlink");
  await removeFusePath(fs, "/alias/moved");
  assert.deepEqual(await readFuseFile(fs, "/alias/link"), encode("data"));
});

test("review: recursive mkdir replays a complete plan in order across explicit mount paths", async () => {
  const root = createMemoryFuseFileSystem();
  const first = createMemoryFuseFileSystem();
  const second = createMemoryFuseFileSystem();
  const fs = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/a", core: first, readOnly: false },
    { path: "/b", core: second, readOnly: false },
  ]);
  await mkdirFusePath(fs, "/a/new/deep/../../new/../..//b/new/deep", { recursive: true, mode: 0o750 });
  assert.equal((await statFusePath(first, "/new/deep")).mode! & 0o777, 0o750);
  assert.equal((await statFusePath(second, "/new/deep")).mode! & 0o777, 0o750);
});

test("review: recursive mkdir execution failures retain documented partial-creation behavior", async () => {
  const base = createMemoryFuseFileSystem();
  let calls = 0;
  const backend = wrapped(base, {
    async mkdir(...args) {
      if (++calls === 2) throw new FsError("ENOSPC");
      return base.mkdir!(...args);
    },
  });
  const fs = createMountFuseFileSystem([{ path: "/", core: backend, readOnly: false }]);
  await assert.rejects(mkdirFusePath(fs, "/one/two/three", { recursive: true }), errno("ENOSPC"));
  assert.equal((await statFusePath(base, "/one")).type, "directory");
  await assert.rejects(statFusePath(base, "/one/two"), errno("ENOENT"));
  assert.equal(calls, 2);
});

test("review: symlink reads use the selected native inode", async () => {
  const base = createMemoryFuseFileSystem();
  await writeFuseFile(base, "/target", encode("data"));
  await symlinkFusePath(base, "target", "/link");
  const entry = await base.lookup(base.root, encode("target"));
  try {
    let reads = 0;
    const backend = wrapped(base, {
      async read(...args) {
        assert.equal(args[0], entry.ino);
        reads++;
        return base.read(...args);
      },
    });
    const fs = createMountFuseFileSystem([{ path: "/", core: backend, readOnly: false }]);
    assert.deepEqual(await readFuseFile(fs, "/link"), encode("data"));
    assert.ok(reads > 0);
  } finally {
    await base.forget(entry.ino, 1);
  }
});

test("review: metadata snapshots omit absent optional fields rather than inventing undefined properties", async () => {
  const base = createMemoryFuseFileSystem();
  const stat: FuseStat = { type: "directory", size: 0n, mode: 0o40755, mtimeNs: 1n, atimeNs: 2n, ctimeNs: 3n };
  const backend = wrapped(base, { async getattr() { return fields(stat, true); } });
  const fs = createMountFuseFileSystem([{ path: "/", core: backend, readOnly: false }]);
  const result = await statFusePath(fs, "/");
  assert.deepEqual(result, { ...stat, conditionalRemoval: false, treeRemoval: false, recursiveRemoval: false });
  for (const field of ["birthtimeNs", "ino", "dev", "nlink", "uid", "gid"]) assert.equal(Object.hasOwn(result, field), false);
});

test("review: ordinary writes through a dangling link create the mounted referent", async () => {
  const base = createMemoryFuseFileSystem();
  const root = createMemoryFuseFileSystem();
  await symlinkFusePath(base, "missing", "/link");
  const fs = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/store", core: base, readOnly: false },
  ]);
  await writeFuseFile(fs, "/store/link", encode("one"));
  await writeFuseFile(fs, "/store/link", encode(" two"), { flag: "a" });
  assert.deepEqual(await readFuseFile(base, "/missing"), encode("one two"));
  const source = (async function* () { yield encode("three"); })();
  await writeFuseFile(fs, "/store/link", source);
  assert.deepEqual(await readFuseFile(base, "/missing"), encode("three"));
  await removeFusePath(base, "/missing");
  await writeFuseFile(base, "/source", encode("copy contents"));
  const copied = await runCopy(fs, "/store/source", "/store/link");
  assert.equal(copied.exitCode, 1, copied.stderr);
  await assert.rejects(statFusePath(base, "/missing"), errno("ENOENT"));
  await assert.rejects(mkdirFusePath(fs, "/store/link/deep", { recursive: true }), errno("ENOTDIR"));
  assert.equal(await readlinkFusePath(base, "/link"), "missing");
  assert.deepEqual(await readFuseDirectory(root, "/"), []);
});
