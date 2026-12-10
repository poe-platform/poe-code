import { linkFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { type FileStat, type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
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
import { createRealFuseFileSystem } from "../../../src/fs/real/index.js";

const sentinel = new TextEncoder().encode("identity guard sentinel\n");

function wrapped(backend: FuseFileSystem, overrides: Partial<FuseFileSystem>): FuseFileSystem {
  return new Proxy(backend, {
    get(target, property) {
      if (Object.hasOwn(overrides, property)) return Reflect.get(overrides, property);
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function guarded(backend: FuseFileSystem) {
  const calls: string[] = [];
  function forbidden(name: string): never {
    calls.push(name);
    throw new FsError("ENOSPC", { message: `unexpected ${name}` });
  }
  const filesystem = wrapped(backend, {
    async readFile() { return forbidden("readFile"); },
    readStream() { return forbidden("readStream"); },
    async writeFile() { forbidden("writeFile"); },
    async writeStream() { forbidden("writeStream"); },
    async appendFile() { forbidden("appendFile"); },
    async copyFile() { forbidden("copyFile"); },
    async rename() { forbidden("rename"); },
    async rm() { forbidden("rm"); },
    async mkdir() { forbidden("mkdir"); },
    async link() { forbidden("link"); },
    async symlink() { forbidden("symlink"); },
    async chmod() { forbidden("chmod"); },
    async utimes() { forbidden("utimes"); },
    async truncate() { forbidden("truncate"); },
  });
  return { filesystem, calls };
}

async function realPair(context: TestContext) {
  const root = await mkdtemp(fileURLToPath(new URL(".real-identity-guard-", import.meta.url)));
  context.after(() => rm(root, { recursive: true, force: true }));
  const left = await createRealFuseFileSystem({ root });
  const right = await createRealFuseFileSystem({ root });
  await left.writeFile("/file", sentinel);
  return { left, right };
}

function failure(code: string, source: string, destination: string) {
  return (error: unknown) => {
    assert.ok(error instanceof FsError);
    assert.equal(error.code, code);
    assert.equal(error.syscall, "copyFile");
    assert.equal(error.path, source);
    assert.equal(error.dest, destination);
    return true;
  };
}

function unchanged(before: FileStat, after: FileStat): void {
  for (const key of ["type", "size", "mode", "mtimeMs", "ctimeMs", "birthtimeMs", "dev", "ino", "nlink"] as const) {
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
        if (alias === "hardlink") await right.link("/file", destination);
        if (alias === "symlink") await right.symlink("/file", destination);
        const origin = guarded(left);
        const target = guarded(right);
        const mount = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:wrap(origin.filesystem),readOnly:false},{path:"/right",core:target.filesystem,readOnly:false}]);
        const sourcePath = `/left${name === "nested" ? "/nested" : ""}/file`;
        const targetPath = `/right${destination}`;
        const source = reverse ? targetPath : sourcePath;
        const dest = reverse ? sourcePath : targetPath;
        const before = await left.stat("/file");
        const entry = await right.lstat(destination);
        const names = await right.readdir("/");
        await assert.rejects(mount.copyFile(source, dest), failure("EINVAL", source, dest));
        assert.deepEqual(origin.calls, []);
        assert.deepEqual(target.calls, []);
        unchanged(before, await left.stat("/file"));
        unchanged(entry, await right.lstat(destination));
        assert.deepEqual(await right.readdir("/"), names);
        assert.deepEqual(await left.readFile("/file"), sentinel);
        assert.deepEqual(await right.readFile(destination), sentinel);
        if (alias === "symlink") assert.equal(await right.readlink(destination), "/file");
      });
    }
  }
}

for (const multipleMounts of [false, true]) {
  test(`same memory backend, multipleMounts=${multipleMounts}: mount rejects before delegation`, async () => {
    const backend = createMemoryFuseFileSystem();
    await writeFuseFile(backend, "/file", sentinel);
    await linkFusePath(backend, "/file", "/alias");
    const guard = guarded(backend);
    const mount = createMountFuseFileSystem({ root: guard.filesystem, ...(multipleMounts ? { mounts: { "/other": guard.filesystem } } : {}) });
    const destination = `${multipleMounts ? "/other" : ""}/alias`;
    await assert.rejects(mount.copyFile("/file", destination), failure("EINVAL", "/file", destination));
    assert.deepEqual(guard.calls, []);
    assert.deepEqual(await readFuseFile(backend, "/file"), sentinel);
  });
}

test("overlapping native roots identify the same file without exposing host paths", async (context) => {
  const root = await mkdtemp(fileURLToPath(new URL(".real-identity-root-", import.meta.url)));
  context.after(() => rm(root, { recursive: true, force: true }));
  const outer = await createRealFuseFileSystem({ root });
  await outer.mkdir("/nested");
  await outer.writeFile("/nested/file", sentinel);
  const inner = await createRealFuseFileSystem({ root: `${root}/nested` });
  const origin = guarded(outer);
  const target = guarded(inner);
  const mount = createMountFuseFileSystem([{path:'/',core:origin.filesystem,readOnly:false},{path:"/alias",core:target.filesystem,readOnly:false}]);
  await assert.rejects(mount.copyFile("/nested/file", "/alias/file"), (error: unknown) => {
    assert.ok(error instanceof FsError);
    assert.equal(error.code, "EINVAL");
    assert.equal(String(error).includes(root), false);
    assert.equal(JSON.stringify(error).includes(root), false);
    return true;
  });
  assert.deepEqual(origin.calls, []);
  assert.deepEqual(target.calls, []);
  assert.deepEqual(await inner.readFile("/file"), sentinel);
});

test("separate native roots and files remain copyable", async (context) => {
  const first = await realPair(context);
  const second = await realPair(context);
  const copied = new TextEncoder().encode("different native source");
  await first.left.writeFile("/file", copied);
  const mount = createMountFuseFileSystem([{path:'/',core:first.left,readOnly:false},{path:"/other",core:second.left,readOnly:false}]);
  await mount.copyFile("/file", "/other/file");
  assert.deepEqual(await first.left.readFile("/file"), copied);
  assert.deepEqual(await second.left.readFile("/file"), copied);
});

function unknownIdentity(backend: FuseFileSystem): FuseFileSystem {
  function omitCoordinates(stat: FileStat): FileStat {
    const { dev: ignoredDev, ino: ignoredIno, ...rest } = stat;
    return rest;
  }
  return wrapped(backend, {
    async stat(path, options) { return omitCoordinates(await backend.stat(path, options)); },
    async lstat(path, options) { return omitCoordinates(await backend.lstat(path, options)); },
  });
}

for (const unknown of ["source", "target", "both"] as const) {
  test(`unknown ${unknown} identity rejects existing cross-mount target before effects`, async () => {
    const left = createMemoryFuseFileSystem();
    const right = createMemoryFuseFileSystem();
    await writeFuseFile(left, "/file", sentinel);
    await writeFuseFile(right, "/file", sentinel);
    const origin = guarded(unknown === "target" ? left : unknownIdentity(left));
    const target = guarded(unknown === "source" ? right : unknownIdentity(right));
    const mount = createMountFuseFileSystem([{path:'/',core:origin.filesystem,readOnly:false},{path:"/right",core:target.filesystem,readOnly:false}]);
    await assert.rejects(mount.copyFile("/file", "/right/file"), failure("ENOTSUP", "/file", "/right/file"));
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
  const target = wrapped(unknownIdentity(right), {
    async writeStream(path, source, options) {
      flags.push(options?.flag);
      return right.writeStream(path, source, options);
    },
  });
  const mount = createMountFuseFileSystem([{path:'/',core:unknownIdentity(left),readOnly:false},{path:"/right",core:target,readOnly:false}]);
  await mount.copyFile("/file", "/right/new");
  assert.deepEqual(flags, ["wx"]);
  assert.deepEqual(await readFuseFile(right, "/new"), sentinel);
  assert.deepEqual(await readFuseFile(left, "/file"), sentinel);
});

for (const streaming of [false, true]) {
  test(`destination races from missing to source alias, streaming=${streaming}: exclusive write preserves source`, async () => {
    const backend = createMemoryFuseFileSystem();
    await writeFuseFile(backend, "/file", sentinel);
    const flags: unknown[] = [];
    const target = wrapped(backend, {
      capabilities: { ...backend.capabilities, streamingWrite: streaming },
      async writeFile(path, data, options) {
        flags.push(options?.flag);
        await linkFusePath(backend, "/file", path);
        return backend.writeFile(path, data, options);
      },
      async writeStream(path, source, options) {
        flags.push(options?.flag);
        await linkFusePath(backend, "/file", path);
        return backend.writeStream(path, source, options);
      },
    });
    const mount = createMountFuseFileSystem([{path:'/',core:backend,readOnly:false},{path:"/right",core:target,readOnly:false}]);
    await assert.rejects(mount.copyFile("/file", "/right/new"), failure("EEXIST", "/file", "/right/new"));
    assert.deepEqual(flags, ["wx"]);
    assert.deepEqual(await readFuseFile(backend, "/file"), sentinel);
    assert.deepEqual(await readFuseFile(backend, "/new"), sentinel);
  });
}

for (const streaming of [false, true]) {
  test(`disjoint failed writer, streaming=${streaming}: source survives genuine target failure`, async () => {
    const left = createMemoryFuseFileSystem();
    const right = createMemoryFuseFileSystem();
    await writeFuseFile(left, "/file", sentinel);
    await writeFuseFile(right, "/file", new TextEncoder().encode("old target"));
    let attempts = 0;
    const target = wrapped(right, {
      capabilities: { ...right.capabilities, streamingWrite: streaming },
      async writeFile(path) {
        attempts++;
        await right.writeFile(path, new Uint8Array());
        throw new FsError("ENOSPC");
      },
      async writeStream(path) {
        attempts++;
        await right.writeFile(path, new Uint8Array());
        throw new FsError("ENOSPC");
      },
    });
    const mount = createMountFuseFileSystem([{path:'/',core:left,readOnly:false},{path:"/right",core:target,readOnly:false}]);
    await assert.rejects(mount.copyFile("/file", "/right/file"), failure("ENOSPC", "/file", "/right/file"));
    assert.equal(attempts, 1);
    assert.deepEqual(await readFuseFile(left, "/file"), sentinel);
    assert.deepEqual(await readFuseFile(right, "/file"), new Uint8Array());
  });
}
