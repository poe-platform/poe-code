import { readFuseDirectory, readFuseFile, setattrFusePath } from "../../../../src/runtime-core.js";
import { statFusePath, symlinkFusePath, type FuseStat, type FuseFileSystem, writeFuseFile } from "../../../../src/runtime-core.js";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import * as native from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../../../../src/fs/overlay/index.js";
import { createReadOnlyFuseFileSystem } from "../../../../src/fs/readonly/index.js";
import { openRealFuseFileSystem } from "../../../../src/fs/real/index.js";
import { decode, encode, immutable, snapshot, wrapped } from "./helpers.js";

type Representation = "enumerable-own" | "nonenumerable-own" | "prototype-accessor";

function reporting(backend: FuseFileSystem, allocation: (stat: FuseStat) => bigint | undefined,
  representation: Representation = "prototype-accessor"): FuseFileSystem {
  const view = wrapped(backend, {});
  const lookup = view.lookup.bind(view), getattr = view.getattr.bind(view);
  function report(stat: FuseStat): FuseStat {
    const source = { ...stat };
    const owner = representation === "prototype-accessor" ? {} : source;
    Object.defineProperty(owner, "allocatedBytes", {
      enumerable: representation === "enumerable-own",
      get() { assert.equal(this, source); return allocation(stat); },
    });
    if (owner !== source) Object.setPrototypeOf(source, owner);
    Object.defineProperty(source, "adapterState", {
      enumerable: true, get() { throw new Error("must not copy unrelated provider metadata"); },
    });
    Object.defineProperty(source, "blocks", { value: 91, enumerable: true });
    return source;
  }
  view.lookup = async (...args) => { const entry = await lookup(...args); return { ...entry, attr: report(entry.attr) }; };
  view.getattr = async (...args) => report(await getattr(...args));
  return view;
}

for (const layer of ["upper", "lower"] as const) {
  for (const representation of ["enumerable-own", "nonenumerable-own", "prototype-accessor"] as const) {
    for (const reported of [undefined, 0n, 1n, 4096n, BigInt(Number.MAX_SAFE_INTEGER)]) {
      test(`${layer} ${representation} forwards reported allocation ${reported}`, async () => {
        const backing = createMemoryFuseFileSystem();
        const storage = createMemoryFuseFileSystem();
        const selected = layer === "upper" ? storage : backing;
        await writeFuseFile(selected, "/file", encode("value"));
        const { lower, mutations } = immutable(backing);
        let current = reported;
        const decorated = reporting(layer === "upper" ? storage : lower, () => current, representation);
        const overlay = createOverlayFuseFileSystem({
          upper: layer === "upper" ? decorated : storage,
          lower: layer === "lower" ? decorated : lower,
        });
        const results = [await statFusePath(overlay, "/file"), await statFusePath(overlay, "/file", { followFinal: false })];
        for (const result of results) {
          assert.equal(result.allocatedBytes, reported);
          assert.equal(Object.hasOwn(result, "allocatedBytes"), reported !== undefined);
          assert.equal(result.size, 5n);
          assert.equal(Object.hasOwn(result, "adapterState"), false);
          assert.equal(Object.hasOwn(result, "blocks"), false);
          if (reported !== undefined) assert.equal(Object.getOwnPropertyDescriptor(result, "allocatedBytes")?.get, undefined);
        }
        current = 8192n;
        for (const result of results) assert.equal(result.allocatedBytes, reported);
        assert.equal((await statFusePath(overlay, "/file")).allocatedBytes, 8192n);
        assert.deepEqual(mutations, []);
        if (layer === "lower") assert.deepEqual(await readFuseDirectory(storage, "/"), []);
      });
    }
  }
}

for (const operation of ["chmod", "appendFile"] as const) {
  for (const upperAllocation of [undefined, 0n, 8192n]) {
    test(`${operation} copy-up replaces lower allocation with upper report ${upperAllocation}`, async () => {
      const backing = createMemoryFuseFileSystem();
      const storage = createMemoryFuseFileSystem();
      await writeFuseFile(backing, "/file", encode("value"));
      const before = await snapshot(backing);
      const { lower, mutations } = immutable(backing);
      const overlay = createOverlayFuseFileSystem({
        upper: reporting(storage, () => upperAllocation),
        lower: reporting(lower, () => 4096n),
      });
      assert.equal((await statFusePath(overlay, "/file")).allocatedBytes, 4096n);
      if (operation === "chmod") await setattrFusePath(overlay, "/file", { mode: 0o600 });
      else await writeFuseFile(overlay, "/file", encode("!"), { flag: "a" });
      const expected = await statFusePath(storage, "/file", { followFinal: false });
      for (const method of ["stat", "lstat"] as const) {
        const result = await statFusePath(overlay, "/file", { followFinal: method === "stat" });
        for (const key of ["type", "size", "mode", "mtimeNs", "ctimeNs", "birthtimeNs", "dev", "ino"] as const) assert.equal(result[key], expected[key], key);
        assert.equal(result.allocatedBytes, upperAllocation);
        assert.equal(Object.hasOwn(result, "allocatedBytes"), upperAllocation !== undefined);
      }
      assert.deepEqual(mutations, []);
      assert.deepEqual(await snapshot(backing), before);
      await overlay.destroy();
      assert.deepEqual((await readFuseDirectory(storage, "/")).map(entry => decode(entry.name)), ["file"]);
    });
  }
}

test("overlay allocation composes through mount and read-only views with link semantics", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", encode("value"));
  await symlinkFusePath(backing, "file", "/link");
  const overlay = createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower: reporting(
    createReadOnlyFuseFileSystem(backing), stat => stat.type === "symlink" ? 0n : stat.type === "file" ? 4096n : undefined,
  ) });
  const filesystem = createReadOnlyFuseFileSystem(createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/data",core:overlay,readOnly:false}]));
  const link = await statFusePath(filesystem, "/data/link", {followFinal:false});
  const target = await statFusePath(filesystem, "/data/link");
  assert.equal(link.type, "symlink");
  assert.equal(link.allocatedBytes, 0n);
  assert.equal(target.type, "file");
  assert.equal(target.allocatedBytes, 4096n);
  assert.equal((await statFusePath(filesystem, "/data")).allocatedBytes, undefined);
});

test("overlay memory allocation stays unknown before and after copy-up", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", new Uint8Array(8192));
  const overlay = createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower: createReadOnlyFuseFileSystem(backing) });
  for (const phase of ["lower", "upper"] as const) {
    if (phase === "upper") await setattrFusePath(overlay, "/file", { mode: 0o600 });
    for (const method of ["stat", "lstat"] as const) {
      const result = await statFusePath(overlay, "/file", { followFinal: method === "stat" });
      assert.equal(result.size, 8192n);
      assert.equal(result.allocatedBytes, undefined);
      assert.equal(Object.hasOwn(result, "allocatedBytes"), false);
    }
  }
  await overlay.destroy();
});

for (const trigger of ["release", "destroy"] as const) {
  test(`stat/lstat do not retire private staging or copy up before ${trigger}`, async () => {
    const backing = createMemoryFuseFileSystem(), storage = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/file", encode("value"));
    const before = await snapshot(backing);
    const { lower, mutations } = immutable(backing);
    const upper = wrapped(storage, {});
    const create = upper.createAnonymous!.bind(upper);
    let staged: Awaited<ReturnType<typeof create>> | undefined;
    upper.createAnonymous = async (...args) => staged = await create(...args);
    const overlay = createOverlayFuseFileSystem({ upper, lower: reporting(lower, () => 4096n) });
    const file = await overlay.createAnonymous!(overlay.root, 0o600);
    assert.ok(staged);
    await overlay.write!(file.ino, file.fh, 0n, encode("staged"));
    const upperBefore = await snapshot(storage);
    for (const followFinal of [true, false]) {
      assert.equal((await statFusePath(overlay, "/file", { followFinal })).allocatedBytes, 4096n);
      await assert.rejects(statFusePath(overlay, "/missing", { followFinal }), { code: "ENOENT" });
    }
    assert.equal((await storage.getattr(staged.ino, staged.fh)).nlink, 0n);
    assert.deepEqual(await storage.read(staged.ino, staged.fh, 0n, 6), encode("staged"));
    assert.deepEqual(await readFuseDirectory(storage, "/"), []);
    assert.deepEqual(await readFuseFile(overlay, "/file"), encode("value"));
    assert.deepEqual(await snapshot(storage), upperBefore);
    if (trigger === "release") {
      await overlay.release(file.ino, file.fh);
      await overlay.forget(file.ino, 1);
    } else await overlay.destroy();
    await assert.rejects(storage.getattr(staged.ino, staged.fh), { code: "EBADF" });
    assert.deepEqual(await snapshot(storage), upperBefore);
    assert.deepEqual(mutations, []);
    assert.deepEqual(await snapshot(backing), before);
    await overlay.destroy();
  });
}

test("Real allocation survives read-only, mount and overlay views and follows actual copy-up metadata", async context => {
  const parent = join(dirname(fileURLToPath(import.meta.url)), "allocation-evidence");
  await native.mkdir(parent, { recursive: true });
  const temporary = await native.mkdtemp(join(parent, ".native-"));
  context.after(async () => {
    await native.rm(temporary, { recursive: true, force: true });
    await assert.rejects(native.lstat(temporary), { code: "ENOENT" });
  });
  const root = await native.realpath(temporary);
  const lowerRoot = join(root, "lower");
  const upperRoot = join(root, "upper");
  await native.mkdir(lowerRoot);
  await native.mkdir(upperRoot);
  await native.writeFile(join(lowerRoot, "dense"), randomBytes(8192), { flag: "wx" });
  const sparse = await native.open(join(lowerRoot, "sparse"), "wx");
  try { await sparse.truncate(1024 * 1024); }
  finally { await sparse.close(); }
  await native.mkdir(join(lowerRoot, "directory"));
  await native.symlink("dense", join(lowerRoot, "link"));
  const lower = await openRealFuseFileSystem(lowerRoot);
  const upper = await openRealFuseFileSystem(upperRoot);
  const overlay = createOverlayFuseFileSystem({ upper, lower: createReadOnlyFuseFileSystem(lower) });
  const views = [
    { name: "read-only", filesystem: createReadOnlyFuseFileSystem(lower), prefix: "" },
    { name: "mount", filesystem: createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/data",core:lower,readOnly:false}]), prefix: "/data" },
    { name: "overlay", filesystem: overlay, prefix: "" },
    { name: "read-only/mount/overlay", filesystem: createReadOnlyFuseFileSystem(createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/data",core:overlay,readOnly:false}])), prefix: "/data" },
  ];
  const observations = [];
  for (const name of ["dense", "sparse", "directory", "link"]) {
    for (const method of ["stat", "lstat"] as const) {
      const before = method === "stat" ? await native.stat(join(lowerRoot, name), { bigint: true })
        : await native.lstat(join(lowerRoot, name), { bigint: true });
      const bytes = before.blocks * 512n;
      const supported = process.platform === "darwin" || process.platform === "linux";
      const expected = supported && before.blocks >= 0n ? bytes : undefined;
      for (const view of views) {
        const result = await statFusePath(view.filesystem, `${view.prefix}/${name}`, { followFinal: method === "stat" });
        assert.equal(result.allocatedBytes, expected, `${view.name} ${method} ${name}`);
        assert.equal(Object.hasOwn(result, "allocatedBytes"), expected !== undefined);
        assert.equal(result.size, before.size);
        assert.equal(result.ino, before.ino);
        assert.equal(result.dev, before.dev);
      }
      const after = method === "stat" ? await native.stat(join(lowerRoot, name), { bigint: true })
        : await native.lstat(join(lowerRoot, name), { bigint: true });
      assert.equal(after.blocks, before.blocks);
      assert.equal(after.ino, before.ino);
      observations.push({ name, method, blocks: before.blocks.toString(), allocatedBytes: expected?.toString() ?? null });
    }
  }
  assert.deepEqual(await native.readdir(upperRoot), []);
  const lowerBefore = await native.stat(join(lowerRoot, "sparse"), { bigint: true });
  assert.equal((await upper.getattr(upper.root)).atomicPublication, false);
  await assert.rejects(setattrFusePath(overlay, "/sparse", { mode: 0o600 }), { code: "ENOTSUP" });
  assert.deepEqual(await native.readdir(upperRoot), []);
  const memory = createMemoryFuseFileSystem();
  const nativeWritable = createOverlayFuseFileSystem({ upper: memory, lower: createReadOnlyFuseFileSystem(lower) });
  // Native stat tuples cannot prove exact content revisions, so copy-up must
  // refuse publication even when the destination can publish atomically.
  await assert.rejects(setattrFusePath(nativeWritable, "/sparse", { mode: 0o600 }), { code: "ENOTSUP" });
  assert.deepEqual(await readFuseDirectory(memory, "/"), []);
  await nativeWritable.destroy();
  // An exact Memory revision permits the same payload to exercise copy-up
  // allocation and metadata accounting without claiming a native guarantee.
  const exactLower = createMemoryFuseFileSystem();
  await writeFuseFile(exactLower, "/sparse", await readFuseFile(lower, "/sparse"));
  const writable = createOverlayFuseFileSystem({ upper: memory, lower: createReadOnlyFuseFileSystem(exactLower) });
  await setattrFusePath(writable, "/sparse", { mode: 0o600 });
  for (const followFinal of [true, false]) {
    const copied = await statFusePath(writable, "/sparse", { followFinal });
    const stored = await statFusePath(memory, "/sparse", { followFinal });
    for (const key of ["allocatedBytes", "type", "size", "mode", "ino", "dev"] as const) assert.equal(copied[key], stored[key], key);
    assert.equal(copied.size, lowerBefore.size);
    assert.equal(copied.mode! & 0o777, 0o600);
  }
  assert.deepEqual(await readFuseFile(writable, "/sparse"), new Uint8Array(1024 * 1024));
  const lowerAfter = await native.stat(join(lowerRoot, "sparse"), { bigint: true });
  assert.equal(lowerAfter.blocks, lowerBefore.blocks);
  assert.equal(lowerAfter.mode, lowerBefore.mode);
  assert.equal(lowerAfter.ino, lowerBefore.ino);
  assert.equal(lowerAfter.size, lowerBefore.size);
  await writable.destroy();
  await exactLower.destroy();
  await memory.destroy();
  for (const view of views.reverse()) await view.filesystem.destroy();
  await upper.destroy();
  await lower.destroy();
  context.diagnostic(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch,
    uv: process.versions.uv, filesystemType: (await native.statfs(root)).type, observations }));
});
