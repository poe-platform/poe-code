import { linkFusePath, removeFusePath, renameFusePath, setattrFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, type FileStat, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError, toByteSource } from "../../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../../../src/fs/overlay/index.js";
import { decode, encode, errno, immutable, snapshot, wrapped } from "./helpers.js";

// Read receipts are opaque optional capabilities, covered by retained-read tests.
type FixtureStat = Required<Omit<FileStat, "readSnapshot">>;
type MutableStat = { -readonly [Field in keyof FixtureStat]: FixtureStat[Field] };

class GetterStat implements FileStat {
  readonly #values: MutableStat;

  constructor(values: MutableStat) { this.#values = values; }

  get type() { return this.#values.type; }
  get filesystemType() { return this.#values.filesystemType; }
  get size() { return this.#values.size; }
  get allocatedBytes() { return this.#values.allocatedBytes; }
  get ioBlockSize() { return this.#values.ioBlockSize; }
  get preferredIoBlockSize() { return this.#values.preferredIoBlockSize; }
  get mode() { return this.#values.mode; }
  get mtimeMs() { return this.#values.mtimeMs; }
  get atimeMs() { return this.#values.atimeMs; }
  get ctimeMs() { return this.#values.ctimeMs; }
  get revision() { return this.#values.revision; }
  get birthtimeMs() { return this.#values.birthtimeMs; }
  get identityScope() { return this.#values.identityScope; }
  get opaqueIdentity() { return this.#values.opaqueIdentity; }
  get opaqueVersion() { return this.#values.opaqueVersion; }
  get ino() { return this.#values.ino; }
  get dev() { return this.#values.dev; }
  get rdevMajor() { return this.#values.rdevMajor; }
  get rdevMinor() { return this.#values.rdevMinor; }
  get nlink() { return this.#values.nlink; }
  get uid() { return this.#values.uid; }
  get gid() { return this.#values.gid; }
}

const metadata: MutableStat = {
  type: "file", filesystemType: "fixture", size: 5, allocatedBytes: 4096, ioBlockSize: 1024, preferredIoBlockSize: 4096, mode: 0o100640, mtimeMs: 101, atimeMs: 102,
  ctimeMs: 103, revision: 7, birthtimeMs: 104, identityScope: Symbol(), opaqueIdentity: "file-identity", opaqueVersion: "file-version", ino: 105, dev: 0, rdevMajor: 0, rdevMinor: 0, nlink: 1, uid: 0, gid: 0,
};

const shapes: Record<string, (values: MutableStat) => FileStat> = {
  "prototype getters": (values) => new GetterStat(values),
  "nonenumerable properties": (values) => Object.create(null, Object.fromEntries(
    Object.keys(metadata).map((field) => [field, {
      enumerable: false,
      get: () => values[field as keyof MutableStat],
    }]),
  )) as FileStat,
};

for (const [name, shape] of Object.entries(shapes)) {
  for (const layer of ["upper", "lower"] as const) {
    test(`${layer} ${name}: stat, lstat and listings snapshot every named metadata field`, async () => {
      const backing = createMemoryFuseFileSystem();
      const storage = createMemoryFuseFileSystem();
      const selected = layer === "upper" ? storage : backing;
      await writeFuseFile(selected, "/file", encode("value"));
      const before = await snapshot(backing);
      const { lower: protectedLower, mutations } = immutable(backing);
      const values = { ...metadata };
      const shaped = shape(values);
      assert.deepEqual(Object.keys(shaped), []);
      const decorated = wrapped(layer === "upper" ? storage : protectedLower, {
        lstat: async (path, options) => path === "/file" ? shaped : selected.lstat(path, options),
      });
      const overlay = createOverlayFuseFileSystem({
        upper: layer === "upper" ? decorated : storage,
        lower: layer === "lower" ? decorated : protectedLower,
      });
      const stat = await statFusePath(overlay, "/file");
      const lstat = await statFusePath(overlay, "/file", { followFinal: false });
      assert.deepEqual(stat, metadata);
      assert.deepEqual(lstat, metadata);
      assert.notEqual(stat, shaped);
      assert.notEqual(stat, lstat);
      for (const copied of [stat, lstat]) {
        for (const field of ["filesystemType", "ioBlockSize", "rdevMajor", "rdevMinor"] as const) {
          const descriptor = Object.getOwnPropertyDescriptor(copied, field);
          assert.ok(descriptor);
          assert.equal(descriptor.get, undefined);
          assert.equal(descriptor.value, metadata[field]);
        }
      }
      const listing = await readFuseDirectory(overlay, "/");
      assert.deepEqual(listing, [{ name: "file", type: "file" }]);
      values.type = "directory";
      values.filesystemType = "changed-fixture";
      values.size = 1234;
      values.allocatedBytes = 8192;
      values.ioBlockSize = 2048;
      values.rdevMajor = 1;
      values.rdevMinor = 3;
      values.preferredIoBlockSize = 8192;
      values.mode = 0o40700;
      values.mtimeMs = values.atimeMs = values.ctimeMs = 987;
      values.birthtimeMs = values.ino = values.dev = values.nlink = values.uid = values.gid = 654;
      values.identityScope = Symbol();
      values.opaqueIdentity = "changed-identity";
      values.opaqueVersion = "changed-version";
      assert.deepEqual(stat, metadata);
      assert.deepEqual(lstat, metadata);
      assert.deepEqual(listing, [{ name: "file", type: "file" }]);
      assert.deepEqual(await statFusePath(overlay, "/file", { followFinal: false }), values);
      Reflect.set(stat, "size", 222);
      Reflect.set(lstat, "uid", 333);
      for (const field of ["ioBlockSize", "rdevMajor", "rdevMinor"] as const) {
        Reflect.set(stat, field, 222);
        Reflect.set(lstat, field, 333);
        assert.equal(shaped[field], values[field]);
      }
      Reflect.set(listing[0]!, "type", "symlink");
      assert.equal(shaped.size, 1234);
      assert.equal(shaped.uid, 654);
      assert.equal(shaped.type, "directory");
      assert.deepEqual(mutations, []);
      assert.deepEqual(await snapshot(backing), before);
    });
  }

  test(`${name}: directory traversal and lower copy-up preserve shaped metadata`, async () => {
    const backing = createMemoryFuseFileSystem();
    const storage = createMemoryFuseFileSystem();
    await mkdirFusePath(backing, "/directory", { mode: 0o750 });
    await writeFuseFile(backing, "/directory/file", encode("value"), { mode: 0o640 });
    const before = await snapshot(backing);
    const { lower, mutations } = immutable(backing);
    const decorated = wrapped(lower, { lstat: async (path, options) => {
      const stat = await statFusePath(backing, path, {followFinal:false,...options});
      return shape({ ...metadata, ...stat });
    } });
    const overlay = createOverlayFuseFileSystem({ upper: storage, lower: decorated });
    assert.equal(decode(await readFuseFile(overlay, "/directory/file")), "value");
    await writeFuseFile(overlay, "/directory/file", encode("!"), { flag: "a" });
    assert.equal(decode(await readFuseFile(overlay, "/directory/file")), "value!");
    assert.equal((await statFusePath(overlay, "/directory/file")).mode & 0o7777, 0o640);
    assert.equal((await statFusePath(storage, "/directory")).mode & 0o7777, 0o750);
    assert.deepEqual(mutations, []);
    assert.deepEqual(await snapshot(backing), before);
  });
}

test("stat snapshots omit absent optional fields and backend-specific references", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", encode("value"));
  const required: FileStat = {
    type: "file", size: 5, mode: 0o100644, atimeMs: 1, mtimeMs: 2, ctimeMs: 3,
  };
  const foreign = { mutable: true };
  const lower = wrapped(immutable(backing).lower, { lstat: async (path, options) =>
    path === "/file" ? { ...required, foreign } : statFusePath(backing, path, {followFinal:false,...options}),
  });
  const overlay = createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower });
  assert.deepEqual(await statFusePath(overlay, "/file"), required);
  assert.deepEqual(await statFusePath(overlay, "/file", { followFinal: false }), required);
  for (const method of ["stat", "lstat"] as const) {
    const stat = await overlay[method]("/file");
    for (const field of ["filesystemType", "ioBlockSize", "rdevMajor", "rdevMinor"] as const) assert.equal(Object.hasOwn(stat, field), false);
  }
});

test("capability metadata cannot be reassigned, redefined, or mutated", () => {
  const overlay = createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower: createMemoryFuseFileSystem() });
  const capabilities = overlay.capabilities;
  assert.equal(Reflect.set(capabilities, "hardlinks", true), false);
  assert.equal(Reflect.set(capabilities, "atomicRename", false), false);
  assert.equal(Reflect.set(overlay, "capabilities", { ...capabilities, hardlinks: true, atomicRename: false }), false);
  assert.throws(() => Object.defineProperty(overlay, "capabilities", { value: { hardlinks: true } }), TypeError);
  assert.equal(overlay.capabilities, capabilities);
  assert.equal(overlay.capabilities.hardlinks, false);
  assert.equal(overlay.capabilities.atomicRename, true);
});

test("a metadata getter failure is not mistaken for backend absence", async () => {
  const backing = createMemoryFuseFileSystem();
  const upper = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", encode("value"));
  const failure = new FsError("ENOENT", { message: "metadata getter failed" });
  const lower = wrapped(immutable(backing).lower, { lstat: async (path, options) =>
    path === "/file" ? { ...metadata, get size(): number { throw failure; } } : statFusePath(backing, path, {followFinal:false,...options}),
  });
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  await assert.rejects(writeFuseFile(overlay, "/file", encode("bad"), { flag: "wx" }), (error: unknown) => error === failure);
  assert.deepEqual(await readFuseDirectory(upper, "/"), []);
  assert.equal(decode(await readFuseFile(backing, "/file")), "value");
});

const mutators: Record<string, (overlay: createOverlayFuseFileSystem, target: string) => Promise<unknown>> = {
  writeFile: (overlay, target) => writeFuseFile(overlay, target, encode("bad")),
  appendFile: (overlay, target) => writeFuseFile(overlay, target, encode("bad"), { flag: "a" }),
  writeStream: (overlay, target) => writeFuseFile(overlay, target, toByteSource("bad")),
  mkdir: (overlay, target) => mkdirFusePath(overlay, target),
  recursiveMkdir: (overlay, target) => mkdirFusePath(overlay, target, { recursive: true }),
  rm: (overlay, target) => removeFusePath(overlay, target, { recursive: true }),
  renameDestination: (overlay, target) => renameFusePath(overlay, "/source", target),
  renameSource: (overlay, target) => renameFusePath(overlay, target, "/destination"),
  copyDestination: (overlay, target) => overlay.copyFile("/source", target),
  copySource: (overlay, target) => overlay.copyFile(target, "/destination"),
  symlink: (overlay, target) => symlinkFusePath(overlay, "/source", target),
  linkDestination: (overlay, target) => linkFusePath(overlay, "/source", target),
  linkSource: (overlay, target) => linkFusePath(overlay, target, "/destination"),
  chmod: (overlay, target) => setattrFusePath(overlay, target, { mode: 0o600 }),
  utimes: (overlay, target) => overlay.utimes(target, 1, 2),
  truncate: (overlay, target) => setattrFusePath(overlay, target, { size: BigInt(undefined) }),
};

for (const [name, mutate] of Object.entries(mutators)) {
  for (const suffix of ["", "/entry/descendant"]) {
    test(`${name} cannot target a recorded private staging ${suffix ? "descendant" : "root"}`, async () => {
      const storage = createMemoryFuseFileSystem();
      const backing = createMemoryFuseFileSystem();
      await writeFuseFile(storage, "/source", encode("source"));
      await writeFuseFile(backing, "/source", encode("lower source"));
      const lowerBefore = await snapshot(backing);
      const { lower, mutations } = immutable(backing);
      let failCleanup = true;
      const upper = wrapped(storage, { rm: async (path, options) => {
        if (failCleanup && path.startsWith("/.virtual-bash-overlay-")) throw new FsError("EIO");
        await storage.rm(path, options);
      } });
      const overlay = createOverlayFuseFileSystem({ upper, lower });
      await writeFuseFile(overlay, "/keeper", encode("keeper"));
      const privateName = (await readFuseDirectory(storage, "/")).find((entry) => entry.name.startsWith(".virtual-bash-overlay-"))!.name;
      const upperBefore = await snapshot(storage);
      await assert.rejects(mutate(overlay, `/${privateName}${suffix}`), (error: unknown) =>
        error instanceof FsError && ["EBUSY", "ENOENT", "ENOTSUP"].includes(error.code));
      assert.deepEqual(await snapshot(storage), upperBefore);
      assert.equal(decode(await readFuseFile(overlay, "/source")), "source");
      failCleanup = false;
      await overlay.cleanup();
      assert.equal(decode(await readFuseFile(overlay, "/source")), "source");
      assert.equal(decode(await readFuseFile(storage, "/source")), "source");
      assert.deepEqual(await readFuseDirectory(overlay, "/"), [{ name: "keeper", type: "file" }, { name: "source", type: "file" }]);
      assert.deepEqual(mutations, []);
      assert.deepEqual(await snapshot(backing), lowerBefore);
    });
  }
}

for (const optional of ["chmod", "utimes", "symlink", "link"] as const) {
  test(`unsupported ${optional} rejects before copy-up or any upper mutation`, async () => {
    const storage = createMemoryFuseFileSystem();
    const backing = createMemoryFuseFileSystem();
    await mkdirFusePath(backing, "/parent");
    await writeFuseFile(backing, "/parent/file", encode("lower"));
    const before = await snapshot(backing);
    const { lower, mutations } = immutable(backing);
    const upperCalls: string[] = [];
    const capabilities = { ...storage.capabilities, permissions: false, timestamps: false, symlinks: false, hardlinks: false };
    const upper = new Proxy(storage, { get(target, property) {
      if (property === "capabilities") return capabilities;
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") return value;
      if (["writeFile", "appendFile", "mkdir", "rm", "rename", "chmod", "utimes", "symlink", "link", "truncate"].includes(String(property))) {
        return async () => { upperCalls.push(String(property)); throw new Error("unexpected upper mutation"); };
      }
      return value.bind(target);
    } });
    const overlay = createOverlayFuseFileSystem({ upper, lower });
    if (optional === "chmod") await assert.rejects(setattrFusePath(overlay, "/parent/file", { mode: 0o600 }), errno("ENOTSUP"));
    if (optional === "utimes") await assert.rejects(overlay.utimes("/parent/file", 1, 2), errno("ENOTSUP"));
    if (optional === "symlink") await assert.rejects(symlinkFusePath(overlay, "/parent/file", "/parent/new"), errno("ENOTSUP"));
    if (optional === "link") await assert.rejects(linkFusePath(overlay, "/parent/file", "/parent/new"), errno("ENOTSUP"));
    assert.deepEqual(upperCalls, []);
    assert.deepEqual(mutations, []);
    assert.deepEqual(await snapshot(backing), before);
  });
}
