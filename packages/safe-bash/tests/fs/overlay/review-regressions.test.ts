import { linkFusePath, removeFusePath, renameFusePath, setattrFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, type FuseStat, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError, toByteSource } from "../../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../../../src/fs/overlay/index.js";
import { run } from "../../commands/helpers.js";
import { decode, encode, errno, immutable, snapshot, wrapped } from "./helpers.js";

const metadata = {
  type: "file" as FuseStat["type"], filesystemType: "fixture", size: 5n, allocatedBytes: 4096n, ioBlockSize: 1024n,
  preferredIoBlockSize: 4096n, mode: 0o100640, mtimeNs: 101n, atimeNs: 102n, ctimeNs: 103n,
  birthtimeNs: 104n, identityDomain: {}, changeVersion: 7n, ino: 105n, dev: 0n,
  rdevMajor: 0n, rdevMinor: 0n, nlink: 1n, uid: 0, gid: 0,
} satisfies FuseStat;

const shapes: Record<string, (values: FuseStat) => FuseStat> = {};
for (const prototype of [true, false]) {
  shapes[prototype ? "prototype getters" : "nonenumerable properties"] = values => {
    const properties = Object.fromEntries(Object.keys(values).map(field => [field, {
      get() { return values[field as keyof FuseStat]; }, enumerable: false,
    }]));
    const owner = Object.create(null, properties);
    return prototype ? Object.create(owner) : owner;
  };
}

function withMetadata(fs: FuseFileSystem, decorate: (attr: FuseStat) => FuseStat): FuseFileSystem {
  const view = wrapped(fs, {});
  const lookup = view.lookup.bind(view), getattr = view.getattr.bind(view);
  view.lookup = async (...args) => { const entry = await lookup(...args); return { ...entry, attr: decorate(entry.attr) }; };
  view.getattr = async (...args) => decorate(await getattr(...args));
  return view;
}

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
      const decorated = withMetadata(layer === "upper" ? storage : protectedLower, attr => attr.type === "file" ? shaped : attr);
      const overlay = createOverlayFuseFileSystem({
        upper: layer === "upper" ? decorated : storage,
        lower: layer === "lower" ? decorated : protectedLower,
      });
      const stat = await statFusePath(overlay, "/file");
      const lstat = await statFusePath(overlay, "/file", { followFinal: false });
      for (const field of Object.keys(metadata) as (keyof typeof metadata)[]) {
        assert.equal(stat[field], metadata[field]);
        assert.equal(lstat[field], metadata[field]);
      }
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
      assert.deepEqual(listing.map(e => ({ name: decode(e.name), type: e.type })), [{ name: "file", type: "file" }]);
      values.type = "directory";
      values.filesystemType = "changed-fixture";
      values.size = 1234n;
      values.allocatedBytes = 8192n;
      values.ioBlockSize = 2048n;
      values.rdevMajor = 1n;
      values.rdevMinor = 3n;
      values.preferredIoBlockSize = 8192n;
      values.mode = 0o40700;
      values.mtimeNs = values.atimeNs = values.ctimeNs = 987n;
      values.birthtimeNs = values.ino = values.dev = values.nlink = 654n;
      values.uid = values.gid = 654;
      values.identityDomain = {};
      values.changeVersion = 8n;
      for (const field of Object.keys(metadata) as (keyof typeof metadata)[]) {
        assert.equal(stat[field], metadata[field]);
        assert.equal(lstat[field], metadata[field]);
      }
      assert.deepEqual(listing.map(e => ({ name: decode(e.name), type: e.type })), [{ name: "file", type: "file" }]);
      const changed = await statFusePath(overlay, "/file", { followFinal: false });
      // Overlay directories report an unknown merged link count as one.
      for (const field of Object.keys(metadata) as (keyof typeof metadata)[]) assert.equal(changed[field], field === "nlink" ? 1n : values[field], field);
      Reflect.set(stat, "size", 222);
      Reflect.set(lstat, "uid", 333);
      for (const field of ["ioBlockSize", "rdevMajor", "rdevMinor"] as const) {
        Reflect.set(stat, field, 222);
        Reflect.set(lstat, field, 333);
        assert.equal(shaped[field], values[field]);
      }
      Reflect.set(listing[0]!, "type", "symlink");
      assert.equal(shaped.size, 1234n);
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
    const decorated = withMetadata(lower, stat => shape({ ...metadata, ...stat }));
    const overlay = createOverlayFuseFileSystem({ upper: storage, lower: decorated });
    assert.equal(decode(await readFuseFile(overlay, "/directory/file")), "value");
    await writeFuseFile(overlay, "/directory/file", encode("!"), { flag: "a" });
    assert.equal(decode(await readFuseFile(overlay, "/directory/file")), "value!");
    assert.equal((await statFusePath(overlay, "/directory/file")).mode! & 0o7777, 0o640);
    assert.equal((await statFusePath(storage, "/directory")).mode! & 0o7777, 0o750);
    assert.deepEqual(mutations, []);
    assert.deepEqual(await snapshot(backing), before);
  });
}

test("stat snapshots omit absent optional fields and backend-specific references", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", encode("value"));
  const required: FuseStat = {
    type: "file", size: 5n, mode: 0o100644, atimeNs: 1n, mtimeNs: 2n, ctimeNs: 3n,
  };
  const foreign = { mutable: true };
  const lower = withMetadata(immutable(backing).lower, stat => stat.type === "file" ? { ...required, foreign } : stat);
  const overlay = createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower });
  for (const followFinal of [true, false]) {
    const stat = await statFusePath(overlay, "/file", { followFinal });
    for (const field of Object.keys(required) as (keyof FuseStat)[]) assert.equal(stat[field], required[field]);
    assert.equal(Object.hasOwn(stat, "foreign"), false);
    for (const field of ["filesystemType", "ioBlockSize", "rdevMajor", "rdevMinor"] as const) assert.equal(Object.hasOwn(stat, field), false);
  }
});

test("editing a capability snapshot cannot change the backing authority", async () => {
  const overlay = createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower: createMemoryFuseFileSystem() });
  const initial = await overlay.getattr(overlay.root);
  assert.equal(initial.treeRemoval, false);
  assert.equal(initial.atomicPublication, true);
  Reflect.set(initial, "treeRemoval", true);
  Object.defineProperty(initial, "atomicPublication", { value: false });
  const current = await overlay.getattr(overlay.root);
  assert.equal(current.treeRemoval, false);
  assert.equal(current.atomicPublication, true);
  const file = await overlay.publish!(overlay.root, encode("file"), toByteSource("value"), { expected: null });
  await overlay.forget(file.ino, 1);
  assert.deepEqual(await readFuseFile(overlay, "/file"), encode("value"));
});

test("a metadata getter failure is not mistaken for backend absence", async () => {
  const backing = createMemoryFuseFileSystem();
  const upper = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", encode("value"));
  const failure = new FsError("ENOENT", { message: "metadata getter failed" });
  const lower = withMetadata(immutable(backing).lower, stat => stat.type === "file"
    ? { ...metadata, get size(): bigint { throw failure; } } : stat);
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  await assert.rejects(writeFuseFile(overlay, "/file", encode("bad"), { flag: "wx" }), (error: unknown) => error instanceof FsError && error.code === "ENOENT" && error.cause === failure);
  assert.deepEqual(await readFuseDirectory(upper, "/"), []);
  assert.equal(decode(await readFuseFile(backing, "/file")), "value");
});

const mutators: Record<string, (overlay: FuseFileSystem, target: string) => Promise<unknown>> = {
  writeFile: (overlay, target) => writeFuseFile(overlay, target, encode("bad")),
  appendFile: (overlay, target) => writeFuseFile(overlay, target, encode("bad"), { flag: "a" }),
  writeStream: (overlay, target) => writeFuseFile(overlay, target, toByteSource("bad")),
  mkdir: (overlay, target) => mkdirFusePath(overlay, target),
  recursiveMkdir: (overlay, target) => mkdirFusePath(overlay, target, { recursive: true }),
  rm: (overlay, target) => removeFusePath(overlay, target, { recursive: true }),
  renameDestination: (overlay, target) => renameFusePath(overlay, "/source", target),
  renameSource: (overlay, target) => renameFusePath(overlay, target, "/destination"),
  copyDestination: (overlay, target) => run("cp", ["/source", target], { fs: overlay, cwd: "/" }).then(result => assert.equal(result.exitCode, 0, result.stderr)),
  copySource: (overlay, target) => run("cp", [target, "/destination"], { fs: overlay, cwd: "/" }).then(result => assert.equal(result.exitCode, 0, result.stderr)),
  symlink: (overlay, target) => symlinkFusePath(overlay, "/source", target),
  linkDestination: (overlay, target) => linkFusePath(overlay, "/source", target),
  linkSource: (overlay, target) => linkFusePath(overlay, target, "/destination"),
  chmod: (overlay, target) => setattrFusePath(overlay, target, { mode: 0o600 }),
  utimes: (overlay, target) => setattrFusePath(overlay, target, { atimeNs: 1n, mtimeNs: 2n }),
  truncate: (overlay, target) => setattrFusePath(overlay, target, { size: 0n }),
};

for (const [name, mutate] of Object.entries(mutators)) {
  for (const suffix of ["", "/entry/descendant"]) {
    test(`${name} on a public ${suffix ? "descendant" : "root entry"} cannot mutate anonymous staging`, async () => {
      const storage = createMemoryFuseFileSystem();
      const backing = createMemoryFuseFileSystem();
      await writeFuseFile(storage, "/source", encode("source"));
      await writeFuseFile(backing, "/source", encode("lower source"));
      const lowerBefore = await snapshot(backing);
      const { lower, mutations } = immutable(backing);
      const overlay = createOverlayFuseFileSystem({ upper: storage, lower });
      const privateFile = await overlay.createAnonymous!(overlay.root, 0o600);
      try {
        await overlay.write!(privateFile.ino, privateFile.fh, 0n, encode("private"));
        const parent = suffix ? "/candidate/entry" : "/";
        if (suffix) await mkdirFusePath(overlay, parent, { recursive: true });
        const target = "/candidate" + suffix;
        if (["rm", "renameSource", "copySource", "linkSource", "chmod", "utimes", "truncate"].includes(name)) {
          await writeFuseFile(overlay, target, encode("public"));
        }
        await mutate(overlay, target);
        assert.deepEqual(await overlay.read(privateFile.ino, privateFile.fh, 0n, 7), encode("private"));
        assert.equal((await overlay.getattr(privateFile.ino, privateFile.fh)).nlink, 0n);
        if (["copySource", "linkSource", "renameSource"].includes(name)) assert.deepEqual(await readFuseFile(overlay, "/destination"), encode("public"));
        if (name === "copyDestination" || name === "linkDestination") assert.deepEqual(await readFuseFile(overlay, target), encode("source"));
      } finally {
        await overlay.release(privateFile.ino, privateFile.fh);
        await overlay.forget(privateFile.ino, 1);
      }
      await assert.rejects(overlay.getattr(privateFile.ino), { code: "EBADF" });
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
    const upper = wrapped(storage, {});
    delete upper.setattr;
    delete upper.symlink;
    delete upper.link;
    upper.mkdir = async () => { upperCalls.push("mkdir"); throw new Error("unexpected copy-up"); };
    upper.publish = async () => { upperCalls.push("publish"); throw new Error("unexpected publication"); };
    const overlay = createOverlayFuseFileSystem({ upper, lower });
    if (optional === "chmod") await assert.rejects(setattrFusePath(overlay, "/parent/file", { mode: 0o600 }), errno("ENOTSUP"));
    if (optional === "utimes") await assert.rejects(setattrFusePath(overlay, "/parent/file", { atimeNs: 1n, mtimeNs: 2n }), errno("ENOTSUP"));
    if (optional === "symlink") await assert.rejects(symlinkFusePath(overlay, "/parent/file", "/parent/new"), errno("ENOTSUP"));
    if (optional === "link") await assert.rejects(linkFusePath(overlay, "/parent/file", "/parent/new"), errno("ENOTSUP"));
    assert.deepEqual(upperCalls, []);
    assert.deepEqual(mutations, []);
    assert.deepEqual(await snapshot(backing), before);
  });
}
