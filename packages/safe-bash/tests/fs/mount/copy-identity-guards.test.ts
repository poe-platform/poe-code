import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath, writeFuseFile, type FuseFileSystem, type FuseStat } from "@poe-code/safe-fs/runtime-core";
import { runCopy, opaque, wrapped } from "./identity-authority-review/implementation/support.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import test from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { FsError } from "../../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../../../src/fs/overlay/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";
import { openRealFuseFileSystem } from "../../../src/fs/real/index.js";

const sentinel = new TextEncoder().encode("identity guard sentinel\n");

function guarded(filesystem: FuseFileSystem, context: TestContext) {
  const calls: string[] = [];
  const tracker = context.mock;
  for (const name of ["open", "read", "write", "append", "create", "publish", "rename", "unlink", "mkdir", "link", "symlink", "setattr"] as const) {
    if (filesystem[name]) tracker.method(filesystem, name, () => {
      calls.push(name);
      throw new FsError("ENOSPC", { message: `unexpected ${name}` });
    }, {});
  }
  return { filesystem, calls };
}

async function realPair(context: TestContext) {
  const root = await mkdtemp(fileURLToPath(new URL(".real-identity-guard-", import.meta.url)));
  context.after(() => rm(root, { recursive: true, force: true }));
  const left = await openRealFuseFileSystem(root);
  const right = await openRealFuseFileSystem(root);
  await writeFuseFile(left, "/file", sentinel);
  context.after(async () => { await Promise.all([left.destroy(), right.destroy()]); });
  return { left, right };
}

function unchanged(before: FuseStat, after: FuseStat): void {
  for (const key of ["type", "size", "mode", "mtimeNs", "ctimeNs", "birthtimeNs", "dev", "ino", "nlink"] as const) {
    assert.equal(after[key], before[key], key);
  }
}

const wrappers = {
  direct: (backend: FuseFileSystem) => backend,
  readonly: (backend: FuseFileSystem) => createReadOnlyFuseFileSystem(backend),
  nested: (backend: FuseFileSystem) => createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/nested",core:backend,readOnly:false}]),
  "overlay-lower": (backend: FuseFileSystem) => createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower: backend }),
  "overlay-upper": (backend: FuseFileSystem) => createOverlayFuseFileSystem({ upper: backend, lower: createMemoryFuseFileSystem() }),
  "readonly-overlay": (backend: FuseFileSystem) => createReadOnlyFuseFileSystem(createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower: backend })),
};

for (const [name, wrap] of Object.entries(wrappers)) {
  for (const alias of ["same-path", "hardlink", "symlink"] as const) {
    for (const reverse of name.includes("readonly") ? [false] : [false, true]) {
      test(`${name} ${alias}, reverse=${reverse}: rejects before I/O or publication`, async (context) => {
        const { left, right } = await realPair(context);
        const destination = alias === "same-path" ? "/file" : "/alias";
        if (alias === "hardlink") await linkFusePath(right, "/file", destination);
        if (alias === "symlink") await symlinkFusePath(right, "/file", destination);
        const origin = guarded(left, context);
        const target = guarded(right, context);
        const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:wrap(origin.filesystem),readOnly:false},{path:"/right",core:target.filesystem,readOnly:false}]);
        const sourcePath = `/left${name === "nested" ? "/nested" : ""}/file`;
        const targetPath = `/right${destination}`;
        const source = reverse ? targetPath : sourcePath;
        const dest = reverse ? sourcePath : targetPath;
        const before = await statFusePath(left, "/file");
        const entry = await statFusePath(right, destination, { followFinal: false });
        const names = await readFuseDirectory(right, "/");
        const result = await runCopy(mount, source, dest);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /same file/u);
        context.mock.restoreAll();
    assert.deepEqual(origin.calls, []);
        assert.deepEqual(target.calls, []);
        unchanged(before, await statFusePath(left, "/file"));
        unchanged(entry, await statFusePath(right, destination, { followFinal: false }));
        assert.deepEqual(await readFuseDirectory(right, "/"), names);
        assert.deepEqual(await readFuseFile(left, "/file"), sentinel);
        assert.deepEqual(await readFuseFile(right, destination), sentinel);
        if (alias === "symlink") assert.equal(await readlinkFusePath(right, destination), "/file");
      });
    }
  }
}

for (const multipleMounts of [false, true]) {
  test(`same memory backend, multipleMounts=${multipleMounts}: mount rejects before delegation`, async context => {
    const backend = createMemoryFuseFileSystem();
    await writeFuseFile(backend, "/file", sentinel);
    await linkFusePath(backend, "/file", "/alias");
    const guard = guarded(backend, context);
    const routes = [{ path: "/", core: guard.filesystem, readOnly: false }];
    if (multipleMounts) routes.push({ path: "/other", core: guard.filesystem, readOnly: false });
    const mount = createMountFuseFileSystem(routes);
    const destination = `${multipleMounts ? "/other" : ""}/alias`;
    const result = await runCopy(mount, "/file", destination);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /same file/u);
    context.mock.restoreAll();
    assert.deepEqual(guard.calls, []);
    assert.deepEqual(await readFuseFile(backend, "/file"), sentinel);
  });
}

test("overlapping native roots identify the same file without exposing host paths", async (context) => {
  const root = await mkdtemp(fileURLToPath(new URL(".real-identity-root-", import.meta.url)));
  context.after(() => rm(root, { recursive: true, force: true }));
  const outer = await openRealFuseFileSystem(root);
  await mkdirFusePath(outer, "/nested");
  await writeFuseFile(outer, "/nested/file", sentinel);
  const inner = await openRealFuseFileSystem(`${root}/nested`);
  context.after(async () => { await Promise.all([outer.destroy(), inner.destroy()]); });
  const origin = guarded(outer, context);
  const target = guarded(inner, context);
  const mount = createMountFuseFileSystem([{path:'/',core:origin.filesystem,readOnly:false},{path:"/alias",core:target.filesystem,readOnly:false}]);
  const result = await runCopy(mount, "/nested/file", "/alias/file");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /same file/u);
  assert.ok(!result.stderr.includes(root));
  context.mock.restoreAll();
    assert.deepEqual(origin.calls, []);
  assert.deepEqual(target.calls, []);
  assert.deepEqual(await readFuseFile(inner, "/file"), sentinel);
});

test("separate native roots and files remain copyable", async (context) => {
  const first = await realPair(context);
  const second = await realPair(context);
  const copied = new TextEncoder().encode("different native source");
  await writeFuseFile(first.left, "/file", copied);
  const mount = createMountFuseFileSystem([{path:'/',core:first.left,readOnly:false},{path:"/other",core:second.left,readOnly:false}]);
  const result = await runCopy(mount, "/file", "/other/file");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readFuseFile(first.left, "/file"), copied);
  assert.deepEqual(await readFuseFile(second.left, "/file"), copied);
});

for (const unknown of ["source", "target", "both"] as const) {
  test(`unknown ${unknown} identity rejects existing cross-mount target before effects`, async context => {
    const left = createMemoryFuseFileSystem();
    const right = createMemoryFuseFileSystem();
    await writeFuseFile(left, "/file", sentinel);
    await writeFuseFile(right, "/file", sentinel);
    const origin = guarded(unknown === "target" ? left : opaque(left), context);
    const target = guarded(unknown === "source" ? right : opaque(right), context);
    const mount = createMountFuseFileSystem([{path:'/',core:origin.filesystem,readOnly:false},{path:"/right",core:target.filesystem,readOnly:false}]);
    const result = await runCopy(mount, "/file", "/right/file");
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /ENOTSUP/u);
    context.mock.restoreAll();
    assert.deepEqual(origin.calls, []);
    assert.deepEqual(target.calls, []);
    assert.deepEqual(await readFuseFile(left, "/file"), sentinel);
    assert.deepEqual(await readFuseFile(right, "/file"), sentinel);
  });
}

test("unknown providers can copy to missing targets using exclusive creation", async () => {
  const left = createMemoryFuseFileSystem();
  const right = createMemoryFuseFileSystem();
  await writeFuseFile(left, "/file", sentinel);
  const flags: unknown[] = [];
  const target = opaque(right, {
    async create(parent, name, options) {
      flags.push(options.flag);
      return right.create!(parent, name, options);
    },
  });
  const mount = createMountFuseFileSystem([{path:"/",core:opaque(left),readOnly:false},{path:"/right",core:target,readOnly:false}]);
  const result = await runCopy(mount, "/file", "/right/new");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(flags, ["wx"]);
  assert.deepEqual(await readFuseFile(right, "/new"), sentinel);
  assert.deepEqual(await readFuseFile(left, "/file"), sentinel);
});

test("exclusive creation preserves a newly arrived alias", async () => {
  const backend = createMemoryFuseFileSystem();
  await writeFuseFile(backend, "/file", sentinel);
  const flags: string[] = [];
  const target = wrapped(backend, {
    async create(parent, name, options) {
      flags.push(options.flag);
      await linkFusePath(backend, "/file", "/new");
      return backend.create!(parent, name, options);
    },
  });
  const mount = createMountFuseFileSystem([
    { path: "/", core: backend, readOnly: false },
    { path: "/right", core: target, readOnly: false },
  ]);
  const result = await runCopy(mount, "/file", "/right/new");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EEXIST/u);
  assert.deepEqual(flags, ["wx"]);
  assert.deepEqual(await readFuseFile(backend, "/file"), sentinel);
  assert.deepEqual(await readFuseFile(backend, "/new"), sentinel);
});

test("disjoint failed writer preserves the source and reports the target error", async () => {
  const left = createMemoryFuseFileSystem();
  const right = createMemoryFuseFileSystem();
  await writeFuseFile(left, "/file", sentinel);
  await writeFuseFile(right, "/file", new TextEncoder().encode("old target"));
  let attempts = 0;
  right.write = async () => { attempts++; throw new FsError("ENOSPC"); };
  const mount = createMountFuseFileSystem([
    { path: "/", core: left, readOnly: false },
    { path: "/right", core: right, readOnly: false },
  ]);
  const result = await runCopy(mount, "/file", "/right/file");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ENOSPC/u);
  assert.equal(attempts, 1);
  assert.deepEqual(await readFuseFile(left, "/file"), sentinel);
  assert.deepEqual(await readFuseFile(right, "/file"), new Uint8Array());
});
