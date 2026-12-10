import { mkdirFusePath, readFuseDirectory, readFuseFile, setattrFusePath } from "@poe-code/safe-fs/runtime-core";
import { statFusePath, symlinkFusePath, type FileStat, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import * as native from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { FsError } from "../../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../../../src/fs/overlay/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";
import { createRealFuseFileSystem } from "../../../src/fs/real/index.js";
import { encode, immutable, snapshot, wrapped } from "./helpers.js";

type Representation = "enumerable-own" | "nonenumerable-own" | "prototype-accessor";

function reporting(backend: FuseFileSystem, allocation: (path: string) => number | undefined,
  representation: Representation = "prototype-accessor"): FuseFileSystem {
  return wrapped(backend, {
    async lstat(path, options) {
      const source = await backend.lstat(path, options);
      const owner = representation === "prototype-accessor" ? {} : source;
      Object.defineProperty(owner, "allocatedBytes", {
        enumerable: representation === "enumerable-own",
        get() {
          assert.equal(this, source);
          return allocation(path);
        },
      });
      if (owner !== source) Object.setPrototypeOf(source, owner);
      Object.defineProperty(source, "adapterState", {
        enumerable: true,
        get() { throw new Error("must not copy unrelated provider metadata"); },
      });
      Object.defineProperty(source, "blocks", { value: 91, enumerable: true });
      return source;
    },
  });
}

for (const layer of ["upper", "lower"] as const) {
  for (const representation of ["enumerable-own", "nonenumerable-own", "prototype-accessor"] as const) {
    for (const reported of [undefined, 0, 1, 4096, Number.MAX_SAFE_INTEGER]) {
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
          assert.equal(result.size, 5);
          assert.equal(Object.hasOwn(result, "adapterState"), false);
          assert.equal(Object.hasOwn(result, "blocks"), false);
          if (reported !== undefined) assert.equal(Object.getOwnPropertyDescriptor(result, "allocatedBytes")?.get, undefined);
        }
        current = 8192;
        for (const result of results) assert.equal(result.allocatedBytes, reported);
        assert.equal((await statFusePath(overlay, "/file")).allocatedBytes, 8192);
        assert.deepEqual(mutations, []);
        if (layer === "lower") assert.deepEqual(await readFuseDirectory(storage, "/"), []);
      });
    }
  }
}

for (const operation of ["chmod", "appendFile"] as const) {
  for (const upperAllocation of [undefined, 0, 8192]) {
    test(`${operation} copy-up replaces lower allocation with upper report ${upperAllocation}`, async () => {
      const backing = createMemoryFuseFileSystem();
      const storage = createMemoryFuseFileSystem();
      await writeFuseFile(backing, "/file", encode("value"));
      const before = await snapshot(backing);
      const { lower, mutations } = immutable(backing);
      const overlay = createOverlayFuseFileSystem({
        upper: reporting(storage, () => upperAllocation),
        lower: reporting(lower, () => 4096),
      });
      assert.equal((await statFusePath(overlay, "/file")).allocatedBytes, 4096);
      if (operation === "chmod") await setattrFusePath(overlay, "/file", { mode: 0o600 });
      else await writeFuseFile(overlay, "/file", encode("!"), { flag: "a" });
      const expected = await statFusePath(storage, "/file", { followFinal: false });
      for (const method of ["stat", "lstat"] as const) {
        const result = await overlay[method]("/file");
        assert.deepEqual(result, { ...expected, ...(upperAllocation === undefined ? {} : { allocatedBytes: upperAllocation }) });
        assert.equal(result.allocatedBytes, upperAllocation);
        assert.equal(Object.hasOwn(result, "allocatedBytes"), upperAllocation !== undefined);
      }
      assert.deepEqual(mutations, []);
      assert.deepEqual(await snapshot(backing), before);
      await overlay.cleanup();
      assert.deepEqual((await readFuseDirectory(storage, "/")).map(entry => entry.name), ["file"]);
    });
  }
}

test("overlay allocation composes through mount and read-only views with link semantics", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", encode("value"));
  await symlinkFusePath(backing, "file", "/link");
  const overlay = createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower: reporting(
    createReadOnlyFuseFileSystem(backing), path => path === "/link" ? 0 : 4096,
  ) });
  const filesystem = createReadOnlyFuseFileSystem(createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/data",core:overlay,readOnly:false}]));
  const link = await statFusePath(filesystem, "/data/link", {followFinal:false});
  const target = await statFusePath(filesystem, "/data/link");
  assert.equal(link.type, "symlink");
  assert.equal(link.allocatedBytes, 0);
  assert.equal(target.type, "file");
  assert.equal(target.allocatedBytes, 4096);
  assert.equal((await statFusePath(filesystem, "/data")).allocatedBytes, undefined);
});

test("overlay memory allocation stays unknown before and after copy-up", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", new Uint8Array(8192));
  const overlay = createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower: createReadOnlyFuseFileSystem(backing) });
  for (const phase of ["lower", "upper"] as const) {
    if (phase === "upper") await setattrFusePath(overlay, "/file", { mode: 0o600 });
    for (const method of ["stat", "lstat"] as const) {
      const result = await overlay[method]("/file");
      assert.equal(result.size, 8192);
      assert.equal(result.allocatedBytes, undefined);
      assert.equal(Object.hasOwn(result, "allocatedBytes"), false);
    }
  }
  await overlay.cleanup();
});

for (const trigger of ["readFile", "cleanup"] as const) {
  test(`stat/lstat do not clean pending staging or copy up; existing ${trigger} cleanup remains`, async context => {
    const backing = createMemoryFuseFileSystem();
    const storage = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/file", encode("value"));
    const before = await snapshot(backing);
    const { lower, mutations } = immutable(backing);
    let denyCleanup = true;
    const removals: string[] = [];
    const mutationCalls: string[] = [];
    const mutators = new Set(["writeFile", "appendFile", "writeStream", "mkdir", "rm", "rmdir",
      "rename", "copyFile", "symlink", "link", "chmod", "utimes", "truncate"]);
    const upper = new Proxy(wrapped(storage, {
      async rm(path, options) {
        removals.push(path);
        if (denyCleanup) throw new FsError("EACCES");
        await storage.rm(path, options);
      },
    }), {
      get(target, property) {
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          if (typeof property === "string" && mutators.has(property)) mutationCalls.push(property);
          return Reflect.apply(value, target, args);
        };
      },
    });
    const overlay = createOverlayFuseFileSystem({ upper, lower: reporting(lower, () => 4096) });
    context.after(async () => { denyCleanup = false; await overlay.cleanup(); });
    await mkdirFusePath(overlay, "/created");
    const staged = await readFuseDirectory(storage, "/");
    assert.ok(staged.some(entry => entry.name.startsWith(".virtual-bash-overlay-")));
    removals.length = 0;
    mutationCalls.length = 0;
    const upperBefore = await snapshot(storage);
    for (const method of ["stat", "lstat"] as const) {
      assert.equal((await overlay[method]("/file")).allocatedBytes, 4096);
      await assert.rejects(overlay[method]("/missing"), { code: "ENOENT" });
    }
    assert.deepEqual(removals, []);
    assert.deepEqual(mutationCalls, []);
    assert.deepEqual(await snapshot(storage), upperBefore);
    assert.deepEqual(mutations, []);
    assert.deepEqual(await snapshot(backing), before);
    denyCleanup = false;
    if (trigger === "readFile") assert.deepEqual(await readFuseFile(overlay, "/file"), encode("value"));
    else {
      assert.deepEqual((await readFuseDirectory(overlay, "/")).map(entry => entry.name), ["created", "file"]);
      assert.deepEqual(removals, []);
      assert.deepEqual(mutationCalls, []);
      await overlay.cleanup();
    }
    assert.ok(removals.length > 0);
    assert.deepEqual((await readFuseDirectory(storage, "/")).map(entry => entry.name), ["created"]);
    assert.deepEqual(mutations, []);
    assert.deepEqual(await snapshot(backing), before);
  });
}

test("Real allocation survives read-only, mount and overlay views and follows actual copy-up metadata", async context => {
  const parent = join(dirname(fileURLToPath(import.meta.url)), "allocation-evidence");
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
  const lower = await createRealFuseFileSystem({ root: lowerRoot });
  const upper = await createRealFuseFileSystem({ root: upperRoot });
  let upperSnapshot: FileStat | undefined;
  const overlay = createOverlayFuseFileSystem({
    upper: wrapped(upper, {
      async lstat(path, options) {
        const stat = await statFusePath(upper, path, {followFinal:false,...options});
        if (path === "/sparse") upperSnapshot = { ...stat };
        return stat;
      },
    }),
    lower: createReadOnlyFuseFileSystem(lower),
  });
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
      const expected = supported && before.blocks >= 0n && bytes <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(bytes) : undefined;
      for (const view of views) {
        const result = await view.filesystem[method](`${view.prefix}/${name}`);
        assert.equal(result.allocatedBytes, expected, `${view.name} ${method} ${name}`);
        assert.equal(Object.hasOwn(result, "allocatedBytes"), expected !== undefined);
        assert.equal(result.size, Number(before.size));
        assert.equal(result.ino, Number(before.ino));
        assert.equal(result.dev, Number(before.dev));
      }
      const after = method === "stat" ? await native.stat(join(lowerRoot, name), { bigint: true })
        : await native.lstat(join(lowerRoot, name), { bigint: true });
      assert.equal(after.blocks, before.blocks);
      assert.equal(after.ino, before.ino);
      observations.push({ name, method, blocks: before.blocks.toString(), allocatedBytes: expected ?? null });
    }
  }
  assert.deepEqual(await native.readdir(upperRoot), []);
  const lowerBefore = await native.stat(join(lowerRoot, "sparse"), { bigint: true });
  await setattrFusePath(overlay, "/sparse", { mode: 0o600 });
  const upperBefore = await native.stat(join(upperRoot, "sparse"), { bigint: true });
  for (const method of ["stat", "lstat"] as const) {
    for (const view of [views[2]!, views[3]!]) {
      upperSnapshot = undefined;
      const result = await view.filesystem[method](`${view.prefix}/sparse`);
      assert.ok(upperSnapshot, `${view.name} ${method} must observe the upper metadata`);
      assert.deepEqual(result, upperSnapshot);
    }
  }
  const upperAfter = await native.stat(join(upperRoot, "sparse"), { bigint: true });
  const lowerAfter = await native.stat(join(lowerRoot, "sparse"), { bigint: true });
  assert.equal(upperAfter.blocks, upperBefore.blocks);
  assert.equal(upperAfter.ino, upperBefore.ino);
  assert.equal(lowerAfter.blocks, lowerBefore.blocks);
  assert.equal(lowerAfter.mode, lowerBefore.mode);
  assert.equal(lowerAfter.ino, lowerBefore.ino);
  assert.equal(lowerAfter.size, lowerBefore.size);
  await overlay.cleanup();
  assert.deepEqual(await native.readdir(upperRoot), ["sparse"]);
  context.diagnostic(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch,
    uv: process.versions.uv, filesystemType: (await native.statfs(root)).type, observations,
    copyUp: { lowerBlocks: lowerAfter.blocks.toString(), upperBlocks: upperAfter.blocks.toString() } }));
});
