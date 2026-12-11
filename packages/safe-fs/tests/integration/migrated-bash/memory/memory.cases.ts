import { createNodeFsBridge } from "../../../../src/node/filesystem.js";
import { setattrFusePath, accessFusePath, readFuseFileStream, openFuseFile } from "../../../../src/runtime-core.js";
import { mkdirFusePath, writeFuseFile, readFuseFile, realpathFusePath, statFusePath, symlinkFusePath, renameFusePath, removeFusePath, readFuseDirectory, readlinkFusePath, linkFusePath } from '../../../../src/runtime-core.js';
import assert from "node:assert/strict";
import test from "node:test";
import { FsError, isFsError } from "../../../../src/contracts/errors.js";
import type { ErrnoCode } from "../../../../src/contracts/errors.js";
import type { ReadStreamOptions } from "../../../../src/contracts/filesystem.js";
import { collectBytes, toByteSource } from "../../../../src/contracts/io.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const text = (data: Uint8Array): string => new TextDecoder().decode(data);
const rejects = async (action: Promise<unknown>, code: ErrnoCode): Promise<void> => {
  await assert.rejects(action, (error: unknown) => isFsError(error, code));
};

test("relative paths, duplicate separators, dot components, and root-clamped parents", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "//a///b/", { recursive: true });
  await writeFuseFile(filesystem, "a/b/./../file", bytes("value"));
  assert.equal(text(await readFuseFile(filesystem, "/../../a//file")), "value");
  assert.equal(await realpathFusePath(filesystem, "a/b/.."), "/a");
  assert.equal(await realpathFusePath(filesystem, "../../.."), "/");
  await mkdirFusePath(filesystem, "/trailing/");
  assert.equal((await statFusePath(filesystem, "/trailing/")).type, "directory");
  assert.equal((await statFusePath(filesystem, ".")).type, "directory");
});

test("non-directory and missing components are not lexically erased by dot-dot", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/file", bytes("safe"));
  for (const path of ["/file/child", "/file/..", "/file/.", "/file/", "/file//"]) {
    await rejects(statFusePath(filesystem, path), "ENOTDIR");
    await rejects(writeFuseFile(filesystem, path, bytes("bad")), "ENOTDIR");
  }
  await rejects(statFusePath(filesystem, "/missing/../file"), "ENOENT");
  assert.equal(text(await readFuseFile(filesystem, "/file")), "safe");
});

test("symlink expansion happens before parent traversal", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "/outside/deep", { recursive: true });
  await mkdirFusePath(filesystem, "/inside");
  await writeFuseFile(filesystem, "/outside/file", bytes("outside"));
  await writeFuseFile(filesystem, "/inside/file", bytes("inside"));
  await symlinkFusePath(filesystem, "/outside/deep", "/inside/link");
  assert.equal(text(await readFuseFile(filesystem, "/inside/link/../file")), "outside");
  assert.equal(await realpathFusePath(filesystem, "/inside/link/.."), "/outside");
  await writeFuseFile(filesystem, "/inside/link/../new", bytes("new"));
  assert.equal(text(await readFuseFile(filesystem, "/outside/new")), "new");
});

test("relative links resolve from their containing directory, including moved directories", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "/one/deep", { recursive: true });
  await writeFuseFile(filesystem, "/one/target", bytes("value"));
  await symlinkFusePath(filesystem, "../target", "/one/deep/link");
  assert.equal(await realpathFusePath(filesystem, "/one/deep/link"), "/one/target");
  await renameFusePath(filesystem, "/one", "/two");
  assert.equal(await realpathFusePath(filesystem, "/two/deep/link"), "/two/target");
});

test("dangling links are observable, exclusive writes refuse them, ordinary writes create targets", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await symlinkFusePath(filesystem, "target", "/link");
  await rejects(statFusePath(filesystem, "/link"), "ENOENT");
  assert.equal((await statFusePath(filesystem, "/link", { followFinal: false })).type, "symlink");
  await rejects(writeFuseFile(filesystem, "/link", bytes("bad"), { flag: "wx" }), "EEXIST");
  await rejects(writeFuseFile(filesystem, "/link", bytes("bad"), { flag: "ax" }), "EEXIST");
  await writeFuseFile(filesystem, "/link", bytes("created"), { flag: "a" });
  assert.equal(text(await readFuseFile(filesystem, "/target")), "created");
  await removeFusePath(filesystem, "/target");
  await removeFusePath(filesystem, "/link");
  assert.deepEqual((await readFuseDirectory(filesystem, "/")).map(entry => ({ name: text(entry.name), type: entry.type })), []);
});

test("self loops, mutual loops, and intermediate loops report ELOOP", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await symlinkFusePath(filesystem, "self", "/self");
  await symlinkFusePath(filesystem, "second", "/first");
  await symlinkFusePath(filesystem, "first", "/second");
  for (const path of ["/self", "/first", "/second", "/self/child"]) {
    await rejects(statFusePath(filesystem, path), "ELOOP");
    await rejects(readFuseFile(filesystem, path), "ELOOP");
    await rejects(realpathFusePath(filesystem, path), "ELOOP");
  }
  assert.equal(await readlinkFusePath(filesystem, "/self"), "self");
  assert.equal((await statFusePath(filesystem, "/self", { followFinal: false })).type, "symlink");
  await removeFusePath(filesystem, "/self");
});

test("exactly 40 symlink traversals succeed while 41 fail", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/target", bytes("value"));
  let previous = "/target";
  for (let index = 0; index < 41; index++) {
    const path = `/link-${index}`;
    await symlinkFusePath(filesystem, previous, path);
    previous = path;
  }
  assert.equal(text(await readFuseFile(filesystem, "/link-39")), "value");
  await rejects(readFuseFile(filesystem, "/link-40"), "ELOOP");
});

test("directory symlinks retain entry types but support traversals and trailing slash stats", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "/actual");
  await symlinkFusePath(filesystem, "actual", "/link");
  await writeFuseFile(filesystem, "/link/file", bytes("value"));
  assert.equal(await realpathFusePath(filesystem, "/link/file"), "/actual/file");
  assert.equal((await statFusePath(filesystem, "/link/", { followFinal: false })).type, "directory");
  assert.deepEqual((await readFuseDirectory(filesystem, "/")).map(entry => ({ name: text(entry.name), type: entry.type })), [
    { name: "actual", type: "directory" }, { name: "link", type: "symlink" },
  ]);
  await removeFusePath(filesystem, "/link", { recursive: true });
  assert.equal(text(await readFuseFile(filesystem, "/actual/file")), "value");
});

test("copy follows links but exclusive copy never replaces a dangling link", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/source", bytes("value"));
  await symlinkFusePath(filesystem, "source", "/source-link");
  await symlinkFusePath(filesystem, "destination", "/destination-link");
  await rejects(createNodeFsBridge(filesystem).copyFile("/source-link", "/destination-link", 1), "EEXIST");
  await createNodeFsBridge(filesystem).copyFile("/source-link", "/destination-link");
  assert.equal(text(await readFuseFile(filesystem, "/destination")), "value");
  assert.equal((await statFusePath(filesystem, "/destination-link", { followFinal: false })).type, "symlink");
  await rejects(createNodeFsBridge(filesystem).copyFile("/source-link", "/source"), "EINVAL");
});

test("renaming symlinks moves the link and replacing one does not touch its target", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/target", bytes("safe"));
  await symlinkFusePath(filesystem, "target", "/link");
  await renameFusePath(filesystem, "/link", "/moved");
  assert.equal(await readlinkFusePath(filesystem, "/moved"), "target");
  await writeFuseFile(filesystem, "/replacement", bytes("new"));
  await renameFusePath(filesystem, "/replacement", "/moved");
  assert.equal(text(await readFuseFile(filesystem, "/moved")), "new");
  assert.equal(text(await readFuseFile(filesystem, "/target")), "safe");
});

test("rename rejects descendant destinations even through aliases and leaves state unchanged", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "/source/child", { recursive: true });
  await symlinkFusePath(filesystem, "/source/child", "/alias");
  for (const destination of ["/source/child/new", "/alias/new"]) {
    await rejects(renameFusePath(filesystem, "/source", destination), "EINVAL");
    assert.equal((await statFusePath(filesystem, "/source/child")).type, "directory");
    await rejects(statFusePath(filesystem, destination), "ENOENT");
  }
});

test("rename type mismatches and nonempty destinations preserve both operands", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "/directory");
  await mkdirFusePath(filesystem, "/nonempty/child", { recursive: true });
  await writeFuseFile(filesystem, "/file", bytes("value"));
  await rejects(renameFusePath(filesystem, "/directory", "/file"), "ENOTDIR");
  await rejects(renameFusePath(filesystem, "/file", "/directory"), "EISDIR");
  await rejects(renameFusePath(filesystem, "/directory", "/nonempty"), "ENOTEMPTY");
  await rejects(renameFusePath(filesystem, "/file", "/missing/new"), "ENOENT");
  assert.equal(text(await readFuseFile(filesystem, "/file")), "value");
  assert.equal((await statFusePath(filesystem, "/directory")).type, "directory");
  await renameFusePath(filesystem, "/nonempty", "/directory");
  assert.equal((await statFusePath(filesystem, "/directory/child")).type, "directory");
});

test("root aliases cannot be removed or renamed", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "/child");
  for (const path of ["/", "//", "/..", ".", "/child/.."]) {
    const code = path.includes(".") ? "EINVAL" : "EBUSY";
    await rejects(removeFusePath(filesystem, path, { recursive: true, force: true }), code);
    await rejects(renameFusePath(filesystem, path, "/other"), "EBUSY");
    await rejects(renameFusePath(filesystem, "/child", path), "EBUSY");
  }
  assert.equal((await statFusePath(filesystem, "/child")).type, "directory");
});

test("POSIX filenames keep Unicode, backslashes, shell characters, and prototype-like names literal", async () => {
  const filesystem = createMemoryFuseFileSystem();
  const names = ["__proto__", "constructor", "a\\b", " space ", "雪", "$(echo ignored)", "*", "-rf", "a\nb"];
  for (const name of names) await writeFuseFile(filesystem, `/${name}`, bytes(name));
  for (const name of names) assert.equal(text(await readFuseFile(filesystem, `/${name}`)), name);
  assert.equal((await readFuseDirectory(filesystem, "/")).length, names.length);
});

test("invalid paths and overlong UTF-8 names fail without side effects", async () => {
  const filesystem = createMemoryFuseFileSystem();
  for (const path of ["/bad\0name", "\0"]) {
    await rejects(writeFuseFile(filesystem, path, bytes("bad")), "EINVAL");
    await rejects(mkdirFusePath(filesystem, path, { recursive: true }), "EINVAL");
    await rejects(removeFusePath(filesystem, path, { force: true }), "EINVAL");
  }
  await rejects(statFusePath(filesystem, ""), "ENOENT");
  await rejects(writeFuseFile(filesystem, `/${"雪".repeat(86)}`, bytes("bad")), "ENAMETOOLONG");
  await writeFuseFile(filesystem, `/${"a".repeat(255)}`, bytes("valid"));
  assert.equal((await readFuseDirectory(filesystem, "/")).length, 1);
});

test("readFile returns byte snapshots and readdir/stat return detached metadata", async () => {
  const filesystem = createMemoryFuseFileSystem();
  const backing = Uint8Array.of(99, 1, 2, 99);
  await writeFuseFile(filesystem, "/file", backing.subarray(1, 3));
  backing.fill(0);
  assert.deepEqual(await readFuseFile(filesystem, "/file"), Uint8Array.of(1, 2));
  const stat = await statFusePath(filesystem, "/file");
  Object.assign(stat, { size: 99, mode: 0 });
  const entries = await readFuseDirectory(filesystem, "/");
  Object.assign(entries[0]!, { name: "mutated" });
  assert.equal((await statFusePath(filesystem, "/file")).size, 2n);
  assert.deepEqual((await readFuseDirectory(filesystem, "/")).map(entry => ({ name: text(entry.name), type: entry.type })), [{ name: "file", type: "file" }]);
});

test("file modes enforce owner access without host identity or umask", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/file", bytes("value"), { mode: 0o600 });
  await setattrFusePath(filesystem, "/file", { mode: 0o200 });
  await rejects(readFuseFile(filesystem, "/file"), "EACCES");
  await writeFuseFile(filesystem, "/file", bytes("next"));
  await setattrFusePath(filesystem, "/file", { mode: 0o400 });
  await rejects(writeFuseFile(filesystem, "/file", bytes("bad")), "EACCES");
  await rejects(writeFuseFile(filesystem, "/file", bytes("bad"), { flag: "a" }), "EACCES");
  await rejects(createNodeFsBridge(filesystem).truncate("/file"), "EACCES");
  await accessFusePath(filesystem, "/file", 0);
  assert.equal(text(await readFuseFile(filesystem, "/file")), "next");
});

test("directory permissions distinguish traversal, listing, and parent mutations", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "/directory");
  await writeFuseFile(filesystem, "/directory/file", bytes("value"));
  await setattrFusePath(filesystem, "/directory", { mode: 0o400 });
  assert.equal((await readFuseDirectory(filesystem, "/directory")).length, 1);
  await rejects(statFusePath(filesystem, "/directory/file"), "EACCES");
  await setattrFusePath(filesystem, "/directory", { mode: 0o100 });
  await rejects(readFuseDirectory(filesystem, "/directory"), "EACCES");
  assert.equal((await statFusePath(filesystem, "/directory/file")).type, "file");
  await rejects(writeFuseFile(filesystem, "/directory/new", bytes("bad")), "EACCES");
  await rejects(removeFusePath(filesystem, "/directory/file"), "EACCES");
  await rejects(renameFusePath(filesystem, "/directory/file", "/moved"), "EACCES");
  await setattrFusePath(filesystem, "/directory", { mode: 0o700 });
  assert.equal(text(await readFuseFile(filesystem, "/directory/file")), "value");
});

test("failed recursive removal is atomic and does not follow symlinks", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "/tree/protected", { recursive: true });
  await writeFuseFile(filesystem, "/tree/protected/file", bytes("safe"));
  await writeFuseFile(filesystem, "/tree/first", bytes("first"));
  await writeFuseFile(filesystem, "/external", bytes("external"));
  await symlinkFusePath(filesystem, "/external", "/tree/link");
  await setattrFusePath(filesystem, "/tree/protected", { mode: 0o500 });
  await rejects(removeFusePath(filesystem, "/tree", { recursive: true }), "EACCES");
  assert.equal(text(await readFuseFile(filesystem, "/tree/first")), "first");
  await setattrFusePath(filesystem, "/tree/protected", { mode: 0o700 });
  await removeFusePath(filesystem, "/tree", { recursive: true });
  assert.equal(text(await readFuseFile(filesystem, "/external")), "external");
});

test("hardlink metadata follows overwrite, rename, chmod, truncate, and recursive unlink", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "/tree");
  await writeFuseFile(filesystem, "/tree/file", bytes("value"));
  await linkFusePath(filesystem, "/tree/file", "/outside");
  await linkFusePath(filesystem, "/outside", "/tree/alias");
  await renameFusePath(filesystem, "/outside", "/tree/file");
  assert.equal((await statFusePath(filesystem, "/outside")).nlink, 3n);
  await createNodeFsBridge(filesystem).truncate("/outside", 2);
  assert.equal(text(await readFuseFile(filesystem, "/tree/alias")), "va");
  await setattrFusePath(filesystem, "/outside", { mode: 0o640 });
  assert.equal((await statFusePath(filesystem, "/tree/file")).mode! & 0o777, 0o640);
  await removeFusePath(filesystem, "/tree", { recursive: true });
  assert.equal((await statFusePath(filesystem, "/outside")).nlink, 1n);
  await rejects(linkFusePath(filesystem, "/", "/bad"), "EPERM");
  await rejects(linkFusePath(filesystem, "/outside", "/outside"), "EEXIST");
});

test("hardlinking a symlink preserves link identity and relative target context", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "/one");
  await mkdirFusePath(filesystem, "/two");
  await writeFuseFile(filesystem, "/one/file", bytes("one"));
  await writeFuseFile(filesystem, "/two/file", bytes("two"));
  await symlinkFusePath(filesystem, "file", "/one/link");
  await linkFusePath(filesystem, "/one/link", "/two/link");
  assert.equal((await statFusePath(filesystem, "/one/link", { followFinal: false })).ino, (await statFusePath(filesystem, "/two/link", { followFinal: false })).ino);
  assert.equal(text(await readFuseFile(filesystem, "/two/link")), "two");
  assert.equal(text(await readFuseFile(filesystem, "/one/link")), "one");
});

test("rename replacement decrements displaced hardlink counts", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/target", bytes("old"));
  await linkFusePath(filesystem, "/target", "/alias");
  await writeFuseFile(filesystem, "/new", bytes("new"));
  await renameFusePath(filesystem, "/new", "/target");
  assert.equal((await statFusePath(filesystem, "/alias")).nlink, 1n);
  assert.equal(text(await readFuseFile(filesystem, "/alias")), "old");
  assert.equal(text(await readFuseFile(filesystem, "/target")), "new");
});

test("timestamps preserve birthtime and explicit values until the relevant operation", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/file", bytes("value"));
  const initial = await statFusePath(filesystem, "/file");
  await setattrFusePath(filesystem, "/file", { atimeNs: -123500000n, mtimeNs: 456250000n });
  const explicit = await statFusePath(filesystem, "/file");
  assert.equal(explicit.atimeNs, -123500000n);
  assert.equal(explicit.mtimeNs, 456250000n);
  await readFuseFile(filesystem, "/file");
  assert.equal((await statFusePath(filesystem, "/file")).mtimeNs, 456250000n);
  assert.ok((await statFusePath(filesystem, "/file")).atimeNs! > 0n);
  await writeFuseFile(filesystem, "/file", bytes("!"), { flag: "a" });
  const final = await statFusePath(filesystem, "/file");
  assert.ok(final.mtimeNs! > 456250000n);
  assert.equal(final.birthtimeNs, initial.birthtimeNs);
  assert.equal(final.ino, initial.ino);
});

test("directory link counts reflect child directory moves", async () => {
  const filesystem = createMemoryFuseFileSystem();
  assert.equal((await statFusePath(filesystem, "/")).nlink, 2n);
  await mkdirFusePath(filesystem, "/one/child", { recursive: true });
  await mkdirFusePath(filesystem, "/two");
  assert.equal((await statFusePath(filesystem, "/")).nlink, 4n);
  assert.equal((await statFusePath(filesystem, "/one")).nlink, 3n);
  await renameFusePath(filesystem, "/one/child", "/two/child");
  assert.equal((await statFusePath(filesystem, "/one")).nlink, 2n);
  assert.equal((await statFusePath(filesystem, "/two")).nlink, 3n);
});

test("numeric options allow unlimited reads and reject invalid values without changing content", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/file", bytes("safe"));
  for (const value of [-1, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await rejects(setattrFusePath(filesystem, "/file", { size: value as unknown as bigint }), "EINVAL");
    if (value === Infinity) assert.equal(text(await readFuseFile(filesystem, "/file", { maxBytes: value })), "safe");
    else await rejects(readFuseFile(filesystem, "/file", { maxBytes: value }), "EINVAL");
    await rejects(setattrFusePath(filesystem, "/file", { mode: value }), "EINVAL");
    await rejects(accessFusePath(filesystem, "/file", value), "EINVAL");
    await rejects(writeFuseFile(filesystem, "/file", bytes("bad"), { mode: value }), "EINVAL");
  }
  await rejects(setattrFusePath(filesystem, "/file", { atimeNs: NaN as unknown as bigint, mtimeNs: 0n }), "EINVAL");
  await rejects(setattrFusePath(filesystem, "/file", { atimeNs: 0n, mtimeNs: Infinity as unknown as bigint }), "EINVAL");
  await rejects(writeFuseFile(filesystem, "/file", bytes("bad"), { flag: "r" }), "EBADF");
  assert.equal(text(await readFuseFile(filesystem, "/file")), "safe");
});

test("errno errors include Node-like codes, negative errno, syscall, source and destination", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await assert.rejects(createNodeFsBridge(filesystem).readFile("/absent"), (error: unknown) => {
    assert.ok(error instanceof FsError);
    assert.equal(error.code, "ENOENT");
    assert.equal(error.path, "/absent");
    assert.equal(error.syscall, "readFile");
    assert.ok(error.errno < 0);
    return true;
  });
  for (const operation of ["rename", "copyFile"] as const) {
    await assert.rejects(createNodeFsBridge(filesystem)[operation]("/source", "/destination"), (error: unknown) => {
      assert.ok(error instanceof FsError);
      assert.equal(error.path, "/source");
      assert.equal(error.dest, "/destination");
      assert.equal(error.syscall, operation);
      return true;
    });
  }
});

test("parallel appends and exclusive creators are linearizable", async () => {
  const filesystem = createMemoryFuseFileSystem();
  const results = await Promise.allSettled(Array.from({ length: 100 }, () => writeFuseFile(filesystem, "/exclusive", bytes("value"), { flag: "wx" })));
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  for (const result of results) if (result.status === "rejected") assert.ok(isFsError(result.reason, "EEXIST"));
  await Promise.all(Array.from({ length: 100 }, (_, index) => writeFuseFile(filesystem, "/append", Uint8Array.of(index), { flag: "a" })));
  assert.deepEqual(await readFuseFile(filesystem, "/append"), Uint8Array.from({ length: 100 }, (_, index) => index));
});

test("seeded mutation sequences match an independent byte-array model", async () => {
  const filesystem = createMemoryFuseFileSystem();
  const model = new Map<string, number[]>();
  let seed = 0x12345678;
  const random = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  for (let iteration = 0; iteration < 1000; iteration++) {
    const path = `/file-${random() % 17}`;
    const operation = random() % 6;
    const payload = Array.from({ length: random() % 12 }, () => random() % 256);
    if (operation === 0) {
      await writeFuseFile(filesystem, path, Uint8Array.from(payload));
      model.set(path, payload);
    } else if (operation === 1) {
      await writeFuseFile(filesystem, path, Uint8Array.from(payload), { flag: "a" });
      model.set(path, [...(model.get(path) ?? []), ...payload]);
    } else if (operation === 2 && model.has(path)) {
      const length = random() % 20;
      await createNodeFsBridge(filesystem).truncate(path, length);
      const previous = model.get(path)!;
      model.set(path, Array.from({ length }, (_, index) => previous[index] ?? 0));
    } else if (operation === 3 && model.has(path)) {
      const destination = `/file-${random() % 17}`;
      await renameFusePath(filesystem, path, destination);
      const previous = model.get(path)!;
      model.delete(path);
      model.set(destination, previous);
    } else if (operation === 4) {
      await removeFusePath(filesystem, path, { force: true });
      model.delete(path);
    } else if (operation === 5 && model.has(path)) {
      const destination = `/copy-${random() % 5}`;
      await createNodeFsBridge(filesystem).copyFile(path, destination);
      model.set(destination, [...model.get(path)!]);
    }
    if (iteration % 25 === 0) {
      assert.deepEqual((await readFuseDirectory(filesystem, "/")).map((entry) => `/${text(entry.name)}`).sort(), [...model.keys()].sort());
      for (const [name, expected] of model) assert.deepEqual([...await readFuseFile(filesystem, name)], expected);
    }
  }
});

test("pre-aborted operations never mutate or consume sources", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/file", bytes("safe"));
  const reason = new Error("stop");
  const options = { signal: AbortSignal.abort(reason) };
  let consumed = false;
  const source = (async function* () { consumed = true; yield bytes("bad"); })();
  const operations = [
    () => readFuseFile(filesystem, "/file", options),
    () => writeFuseFile(filesystem, "/file", bytes("bad"), options),
    () => writeFuseFile(filesystem, "/file", bytes("bad"), { ...options, flag: "a" }),
    () => statFusePath(filesystem, "/file", options),
    () => statFusePath(filesystem, "/file", options),
    () => readFuseDirectory(filesystem, "/", options),
    () => mkdirFusePath(filesystem, "/new", options),
    () => removeFusePath(filesystem, "/file", options),
    () => renameFusePath(filesystem, "/file", "/new", options),
    () => realpathFusePath(filesystem, "/file", options),
    () => accessFusePath(filesystem, "/file", 0, options),
    () => readlinkFusePath(filesystem, "/file", options),
    () => symlinkFusePath(filesystem, "file", "/link", options),
    () => linkFusePath(filesystem, "/file", "/link", options),
    () => setattrFusePath(filesystem, "/file", { mode: 0 }, options),
    () => setattrFusePath(filesystem, "/file", { atimeNs: 0n, mtimeNs: 0n }, options),
    () => setattrFusePath(filesystem, "/file", { size: 0n }, options),
    () => collectBytes(readFuseFileStream(filesystem, "/file", options), { maxBytes: 100 }),
    () => writeFuseFile(filesystem, "/file", source, options),
  ];
  for (const operation of operations) await assert.rejects(operation(), (error: unknown) => error === reason);
  await assert.rejects(createNodeFsBridge(filesystem, options).copyFile("/file", "/new"), { name: "AbortError" });
  assert.equal(consumed, false);
  assert.equal(text(await readFuseFile(filesystem, "/file")), "safe");
  assert.deepEqual((await readFuseDirectory(filesystem, "/")).map((entry) => text(entry.name)), ["file"]);
});

test("read streams use stable snapshots and chunks do not alias storage", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/file", bytes("abcdef"));
  const iterator = readFuseFileStream(filesystem, "/file", { chunkSize: 2 })[Symbol.asyncIterator]();
  const first = await iterator.next();
  assert.equal(text(first.value!), "ab");
  first.value!.fill(0);
  await writeFuseFile(filesystem, "/file", bytes("new"));
  assert.equal(text((await iterator.next()).value!), "cd");
  assert.equal(text((await iterator.next()).value!), "ef");
  assert.equal((await iterator.next()).done, true);
  assert.equal(text(await readFuseFile(filesystem, "/file")), "new");
});

test("read stream bounds handle empty ranges, EOF, and invalid options", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/file", bytes("abc"));
  for (const options of [{ start: 9 }, { start: 2, endExclusive: 2 }, { endExclusive: 0 }]) {
    assert.equal((await collectBytes(readFuseFileStream(filesystem, "/file", options), { maxBytes: 10 })).length, 0);
  }
  assert.equal(text(await collectBytes(readFuseFileStream(filesystem, "/file", { endExclusive: 100 }), { maxBytes: 10 })), "abc");
  const invalid: ReadStreamOptions[] = [
    { start: -1 }, { start: 0.5 }, { endExclusive: NaN }, { start: 2, endExclusive: 1 },
    { chunkSize: 0 }, { chunkSize: -1 }, { chunkSize: Infinity },
  ];
  for (const options of invalid) await rejects(collectBytes(readFuseFileStream(filesystem, "/file", options), { maxBytes: 10 }), "EINVAL");
});

test("write streams preserve partial writes on source errors and close producers", async () => {
  const filesystem = createMemoryFuseFileSystem();
  let closed = false;
  const failure = new Error("producer failed");
  const source = (async function* () {
    try {
      yield bytes("prefix");
      throw failure;
    } finally { closed = true; }
  })();
  await assert.rejects(writeFuseFile(filesystem, "/file", source), (error: unknown) => error === failure);
  assert.equal(closed, true);
  assert.equal(text(await readFuseFile(filesystem, "/file")), "prefix");
  await writeFuseFile(filesystem, "/file", toByteSource(""));
  assert.equal((await statFusePath(filesystem, "/file")).size, 0n);
});

test("stream cancellation closes generators and preserves only accepted chunks", async () => {
  const filesystem = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error("stop streaming");
  let closed = false;
  const source = (async function* () {
    try {
      yield bytes("first");
      controller.abort(reason);
      yield bytes("second");
    } finally { closed = true; }
  })();
  await assert.rejects(writeFuseFile(filesystem, "/file", source, { signal: controller.signal }), (error: unknown) => error === reason);
  assert.equal(closed, true);
  assert.equal(text(await readFuseFile(filesystem, "/file")), "first");
  const readController = new AbortController();
  const iterator = readFuseFileStream(filesystem, "/file", { signal: readController.signal, chunkSize: 1 })[Symbol.asyncIterator]();
  assert.equal(text((await iterator.next()).value!), "f");
  readController.abort(reason);
  await assert.rejects(iterator.next(), (error: unknown) => error === reason);
});

test("write streams target opened inodes rather than resolving paths after every chunk", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/file", bytes("old"));
  const source = (async function* () {
    yield bytes("first");
    await renameFusePath(filesystem, "/file", "/moved");
    await writeFuseFile(filesystem, "/file", bytes("replacement"));
    yield bytes("second");
  })();
  await writeFuseFile(filesystem, "/file", source);
  assert.equal(text(await readFuseFile(filesystem, "/moved")), "firstsecond");
  assert.equal(text(await readFuseFile(filesystem, "/file")), "replacement");
});

test("invalid byte values are rejected before overwrite and while streaming", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/file", bytes("safe"));
  await assert.rejects(writeFuseFile(filesystem, "/file", "bad" as unknown as Uint8Array), { code: "EINVAL" });
  assert.equal(text(await readFuseFile(filesystem, "/file")), "safe");
  const source = (async function* () { yield "bad" as unknown as Uint8Array; })();
  await assert.rejects(writeFuseFile(filesystem, "/stream", source), TypeError);
});

test("destructive operations on slash-suffixed symlinks never mutate their targets", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "/target/nested", { recursive: true });
  await writeFuseFile(filesystem, "/target/nested/file", bytes("safe"));
  await symlinkFusePath(filesystem, "target", "/link");
  await mkdirFusePath(filesystem, "/source");
  await rejects(removeFusePath(filesystem, "/link/", { recursive: true }), "ENOTDIR");
  await rejects(renameFusePath(filesystem, "/link/", "/moved"), "ENOTDIR");
  await rejects(renameFusePath(filesystem, "/source", "/link/"), "ENOTDIR");
  assert.equal(await readlinkFusePath(filesystem, "/link"), "target");
  assert.equal(text(await readFuseFile(filesystem, "/target/nested/file")), "safe");
  assert.equal((await statFusePath(filesystem, "/source")).type, "directory");
});

test("terminal dot components do not remove or move their containing directory", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "/target/nested", { recursive: true });
  await rejects(removeFusePath(filesystem, "/target/.", { recursive: true }), "EINVAL");
  await rejects(removeFusePath(filesystem, "/target/nested/..", { recursive: true }), "EINVAL");
  await rejects(renameFusePath(filesystem, "/target/.", "/moved"), "EBUSY");
  await rejects(renameFusePath(filesystem, "/target/nested", "/target/."), "EBUSY");
  assert.equal((await statFusePath(filesystem, "/target/nested")).type, "directory");
});

test("deep recursive removal uses bounded call-stack space", async () => {
  const depth = 12000;
  // Retain the leaf descriptor and allow one transient directory handle.
  const filesystem = createMemoryFuseFileSystem({ maxMetadataUnits: depth * 2 + 5 });
  await mkdirFusePath(filesystem, "/deep");
  await writeFuseFile(filesystem, "/deep/file", bytes("value"));
  const leaf = await openFuseFile(filesystem, "/deep/file", { flag: "r" });
  try {
    // Build the deep tree without submitting an over-budget pathname.
    for (let index = 1; index < depth; index++) {
      await mkdirFusePath(filesystem, "/parent");
      await renameFusePath(filesystem, "/deep", "/parent/deep");
      await renameFusePath(filesystem, "/parent", "/deep");
    }
    const content = await filesystem.read(leaf.ino, leaf.fh, 0n, 5);
    assert.equal(content.length, 5);
    assert.deepEqual(content, bytes("value"));
    await removeFusePath(filesystem, "/deep", { recursive: true });
    assert.deepEqual((await readFuseDirectory(filesystem, "/")).map(entry => ({ name: text(entry.name), type: entry.type })), []);
    assert.equal((await filesystem.getattr(leaf.ino, leaf.fh)).nlink, 0n);
  } finally { await leaf.release(); }
});

test("directory rename accepts a new slash-suffixed destination", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "/source");
  await renameFusePath(filesystem, "/source/", "/destination/");
  assert.equal((await statFusePath(filesystem, "/destination")).type, "directory");
});

test("many-chunk streaming writes preserve byte order and logical size", async () => {
  const filesystem = createMemoryFuseFileSystem();
  const count = 4096;
  const chunkSize = 1024;
  const source = (async function* () {
    const chunk = new Uint8Array(chunkSize);
    for (let index = 0; index < count; index++) {
      chunk.fill(index % 251);
      yield chunk;
    }
    chunk.fill(255);
  })();
  await writeFuseFile(filesystem, "/large", source);
  assert.equal((await statFusePath(filesystem, "/large")).size, BigInt(count * chunkSize));
  const content = await readFuseFile(filesystem, "/large");
  for (let index = 0; index < count; index++) {
    assert.ok(content.subarray(index * chunkSize, (index + 1) * chunkSize).every((value) => value === index % 251));
  }
});

test("append capacity does not expose unwritten bytes or alter in-flight read snapshots", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/file", bytes("abc"), { flag: "a" });
  const iterator = readFuseFileStream(filesystem, "/file", { chunkSize: 1 })[Symbol.asyncIterator]();
  assert.equal(text((await iterator.next()).value!), "a");
  await writeFuseFile(filesystem, "/file", bytes("def"), { flag: "a" });
  assert.equal(text((await iterator.next()).value!), "b");
  assert.equal(text((await iterator.next()).value!), "c");
  assert.equal((await iterator.next()).done, true);
  assert.equal(text(await readFuseFile(filesystem, "/file")), "abcdef");
  await createNodeFsBridge(filesystem).truncate("/file", 2);
  await createNodeFsBridge(filesystem).truncate("/file", 6);
  assert.deepEqual(await readFuseFile(filesystem, "/file"), Uint8Array.of(97, 98, 0, 0, 0, 0));
});
