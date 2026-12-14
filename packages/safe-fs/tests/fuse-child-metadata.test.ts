import assert from "node:assert/strict";
import { test } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import type { FsOptions } from "../src/contracts/filesystem.js";
import type { FuseDirectoryEntry, FuseInode } from "../src/contracts/fuse.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";
import { iterateFuseDirectory, readFuseDirectory, statFuseChildren, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

const name = (value: string) => new TextEncoder().encode(value);
async function fixture(count = 2) {
  const core = createMemoryFuseFileSystem();
  const directory = await core.mkdir!(core.root, name("dir"), 0o755);
  await core.forget(directory.ino, 1);
  for (let i = 0; i < count; i++) await writeFuseFile(core, `/dir/f${i}`, Uint8Array.of(i & 255));
  const calls: string[] = [], legacy: string[] = [];
  let forgets = 0;
  const fs = { ...core,
    async statChild(parent: FuseInode, child: Uint8Array, options: FsOptions = {}) {
      calls.push("stat");
      const entry = await core.lookup(parent, child, options);
      try { return { ...entry.attr, treeRemoval: true }; } finally { await core.forget(entry.ino, 1); }
    },
    async statChildren(parent: FuseInode, children: readonly Uint8Array[], options: FsOptions = {}) {
      calls.push(`stats:${children.length}`);
      return Promise.all(children.map(async child => {
        try {
          const entry = await core.lookup(parent, child, options);
          try { return { ...entry.attr, treeRemoval: true }; } finally { await core.forget(entry.ino, 1); }
        } catch (error) { if (error instanceof FsError) return error; throw error; }
      }));
    },
    async readdirChild(parent: FuseInode, child: Uint8Array | undefined, maxEntries: number, options: FsOptions = {}) {
      calls.push(child === undefined ? "list-self" : "list-child");
      const entry = child === undefined ? undefined : await core.lookup(parent, child, options);
      try {
        if (entry?.attr.type === "symlink") throw new FsError("ENOTSUP");
        const ino = entry?.ino ?? parent, dh = await core.opendir(ino, options);
        try {
          const page = await core.readdir(ino, dh, 0n, 130, options);
          if (page.entries.length > maxEntries) throw new FsError("EFBIG");
          if (!page.eof || page.entries.length > 128) throw new FsError("ENOTSUP");
          return page.entries;
        } finally { await core.releasedir(ino, dh); }
      } finally { if (entry) await core.forget(entry.ino, 1); }
    },
    async lookup(...args: Parameters<typeof core.lookup>) { legacy.push("lookup"); return core.lookup(...args); },
    async getattr(...args: Parameters<typeof core.getattr>) { legacy.push("getattr"); return core.getattr(...args); },
    async opendir(...args: Parameters<typeof core.opendir>) { legacy.push("opendir"); return core.opendir(...args); },
    async readdir(...args: Parameters<typeof core.readdir>) { legacy.push("readdir"); return core.readdir(...args); },
    async forget(...args: Parameters<typeof core.forget>) { forgets++; return core.forget(...args); },
  };
  return { fs, core, calls, legacy, forgets: () => forgets };
}

test("stat observes final metadata without reading or retaining the target", async () => {
  const f = await fixture();
  const fs = { ...f.fs, async access(ino: FuseInode, mask: number, options?: FsOptions) {
    if (mask & 4) throw new FsError("EACCES"); return f.core.access(ino, mask, options);
  } };
  try {
    assert.equal((await statFusePath(fs, "/dir/f0")).size, 1n);
    assert.deepEqual(f.calls, ["stat"]);
    assert.deepEqual(f.legacy, ["lookup"]);
    assert.equal(f.forgets(), 1);
  } finally { await f.core.destroy(); }
});

test.each([0, 128, 129])("complete listing at %i entries uses the bounded path or paged fallback", async count => {
  const f = await fixture(count);
  try {
    assert.equal((await readFuseDirectory(f.fs, "/dir")).length, count);
    assert.deepEqual(f.calls, ["list-child"]);
    assert.equal(f.legacy.includes("opendir"), count > 128);
  } finally { await f.core.destroy(); }
});

test("caller overflow is EFBIG while the independent optimization bound falls back", async () => {
  const f = await fixture(129);
  try {
    for (const maxEntries of [0, 128]) await assert.rejects(readFuseDirectory(f.fs, "/dir", { maxEntries }), { code: "EFBIG" });
    assert.equal(f.legacy.length, 0);
    assert.equal((await readFuseDirectory(f.fs, "/dir", { maxEntries: 129 })).length, 129);
    assert.ok(f.legacy.includes("opendir"));
    for (const maxEntries of [-1, NaN, 0.5]) await assert.rejects(readFuseDirectory(f.fs, "/dir", { maxEntries }), { code: "EINVAL" });
  } finally { await f.core.destroy(); }
});

test("root listing needs directory read but does not add search/getattr or a handle", async () => {
  const f = await fixture();
  const fs = { ...f.fs, async access() { throw new FsError("EACCES"); } };
  try {
    const entries = await readFuseDirectory(fs, "/");
    assert.deepEqual(entries.map(entry => new TextDecoder().decode(entry.name)), ["dir"]);
    assert.deepEqual(f.calls, ["list-self"]);
    assert.deepEqual(f.legacy, []);
  } finally { await f.core.destroy(); }
});

test("directory streaming remains paged and symlinks retain shared resolution", async () => {
  const f = await fixture();
  const link = await f.core.symlink!(f.core.root, name("link"), name("/dir"));
  await f.core.forget(link.ino, 1);
  try {
    for await (const entry of iterateFuseDirectory(f.fs, "/dir")) assert.ok(entry.name.length);
    assert.deepEqual(f.calls, []);
    assert.equal((await statFusePath(f.fs, "/link", { followFinal: false })).type, "symlink");
    assert.equal((await statFusePath(f.fs, "/link")).type, "directory");
    assert.equal((await readFuseDirectory(f.fs, "/link")).length, 2);
    await assert.rejects(statFusePath(f.fs, "/dir/f0/"), { code: "ENOTDIR" });
    await assert.rejects(statFusePath(f.fs, "/../dir", { root: f.fs.root }), { code: "EACCES" });
  } finally { await f.core.destroy(); }
});

test("complete listings own names and reject malformed results without fallback", async () => {
  const f = await fixture(), entry = { name: name("owned"), type: "file" as const, nextOffset: 1n };
  try {
    const fs = { ...f.fs, async readdirChild() { return [entry]; } };
    const result = await readFuseDirectory(fs, "/dir");
    entry.name[0] = 0;
    assert.equal(new TextDecoder().decode(result[0]!.name), "owned");
    for (const invalid of [undefined, null, {}, [entry], [{ ...entry, name: name("fine"), nextOffset: 0n }]]) {
      const invalidFs = { ...f.fs, async readdirChild() { return invalid as readonly FuseDirectoryEntry[]; } };
      await assert.rejects(readFuseDirectory(invalidFs, "/dir"), { code: "EIO" });
    }
    assert.deepEqual(f.legacy, []);
  } finally { await f.core.destroy(); }
});

test.each(["scope", "quota", "mount", "devices", "readonly"])("%s forwards metadata capabilities with its ownership and policy", async kind => {
  const f = await fixture(), foreign = createMemoryFuseFileSystem();
  const view = kind === "scope" ? scopeFuseFileSystem(f.fs, () => {}, new AbortController().signal)
    : kind === "quota" ? createQuotaFuseFileSystem(f.fs, { maxOpenFiles: 0 })
    : kind === "mount" ? createMountFuseFileSystem([{ path: "/", core: f.fs, readOnly: true }])
    : kind === "devices" ? createDeviceFuseFileSystem(f.fs) : createReadOnlyFuseFileSystem(f.fs);
  try {
    const attr = await statFusePath(view, "/dir");
    if (kind === "readonly" || kind === "mount") assert.equal(attr.treeRemoval, false);
    assert.equal((await readFuseDirectory(view, "/dir")).length, 2);
    assert.deepEqual(f.calls, ["stat", "list-child"]);
    await assert.rejects(view.statChild!(foreign.root, name("dir")), { code: "EBADF" });
  } finally { await view.destroy(); await foreign.destroy(); await f.core.destroy(); }
});

test("mounted root listing preserves readonly parent search and injected mount/device children", async () => {
  const f = await fixture(), root = createMemoryFuseFileSystem(), home = createMemoryFuseFileSystem();
  const mount = createMountFuseFileSystem([{ path: "/", core: root, readOnly: true }, { path: "/home", core: home, readOnly: true }, { path: "/home/user", core: f.fs, readOnly: false }]);
  const quota = createQuotaFuseFileSystem(mount, { maxOpenFiles: 32, maxFileBytes: 100 * 1024 * 1024 });
  const devices = createDeviceFuseFileSystem(quota), scoped = scopeFuseFileSystem(devices, () => {}, new AbortController().signal, { creationMask: 0o022 });
  try {
    assert.equal((await readFuseDirectory(scoped, "/home/user")).length, 1);
    assert.deepEqual(f.calls, ["list-self"]);
    assert.deepEqual(f.legacy, []);
    const names = (await readFuseDirectory(scoped, "/")).map(entry => new TextDecoder().decode(entry.name));
    assert.ok(names.includes("home")); assert.ok(names.includes("dev"));
  } finally { await scoped.destroy(); await devices.destroy(); await quota.destroy(); await mount.destroy(); await root.destroy(); await home.destroy(); await f.core.destroy(); }
});

test("production stack batches child metadata and leaves mount points, failures and symlinked directories to path stat", async () => {
  const f = await fixture(1200), root = createMemoryFuseFileSystem(), home = createMemoryFuseFileSystem(), nested = createMemoryFuseFileSystem();
  await f.core.symlink!(f.core.root, name("alias"), name("dir"));
  const mount = createMountFuseFileSystem([{ path: "/", core: root, readOnly: true }, { path: "/home", core: home, readOnly: true }, { path: "/home/user", core: f.fs, readOnly: false }, { path: "/home/user/dir/mounted", core: nested, readOnly: true }]);
  const quota = createQuotaFuseFileSystem(mount, { maxOpenFiles: 32, maxFileBytes: 100 * 1024 * 1024 });
  const devices = createDeviceFuseFileSystem(quota), scoped = createReadOnlyFuseFileSystem(scopeFuseFileSystem(devices, () => {}, new AbortController().signal));
  try {
    const names = [...Array.from({ length: 1200 }, (_, i) => `f${i}`), "missing", "mounted"];
    f.calls.length = 0;
    const stats = await statFuseChildren(scoped, "/home/user/dir", names);
    assert.deepEqual(f.calls, ["stats:1000", "stats:201"]);
    assert.equal(stats.length, 1202);
    assert.equal(stats[1199]!.size, 1n);
    assert.equal(stats[1199]!.treeRemoval, false);
    assert.equal(stats[1200], undefined);
    assert.equal(stats[1201], undefined);
    f.calls.length = 0;
    assert.deepEqual(await statFuseChildren(scoped, "/home/user/alias", ["f0"]), [undefined]);
    assert.deepEqual(await statFuseChildren(scoped, "/home/user/absent", ["f0"]), [undefined]);
    assert.deepEqual(f.calls, []);
    await assert.rejects(statFuseChildren(scoped, "/home/user/dir", ["f0"], { signal: AbortSignal.abort(new Error("stop")) }), { message: "stop" });
    for (const [code, settles] of [["EACCES", true], ["ETIMEDOUT", false]] as const) {
      const failing = { ...scoped, async statChildren() { throw new FsError(code); } };
      if (settles) assert.deepEqual(await statFuseChildren(failing, "/home/user/dir", ["f0"]), [undefined]);
      else await assert.rejects(statFuseChildren(failing, "/home/user/dir", ["f0"]), { code });
    }
  } finally {
    await scoped.destroy(); await devices.destroy(); await quota.destroy(); await mount.destroy();
    await root.destroy(); await home.destroy(); await nested.destroy(); await f.core.destroy();
  }
});

test("scoped writable roots decline statChild rather than lose metadata restrictions", async () => {
  const f = await fixture(), scoped = scopeFuseFileSystem(f.fs, () => {}, new AbortController().signal, { writableRoots: [] });
  try { assert.equal((await statFusePath(scoped, "/dir")).treeRemoval, false); assert.deepEqual(f.calls, []); }
  finally { await scoped.destroy(); await f.core.destroy(); }
});

test("metadata cancellation and cleanup failure retain ancestor cleanup without retry", async () => {
  for (const directory of [false, true]) {
    const f = await fixture(), controller = new AbortController(), reason = new Error("cancel");
    const fs = { ...f.fs,
      async statChild() { controller.abort(reason); return f.core.getattr(f.core.root); },
      async readdirChild() { controller.abort(reason); return []; },
    };
    try {
      await assert.rejects(directory ? readFuseDirectory(fs, "/dir/f0", { signal: controller.signal })
        : statFusePath(fs, "/dir/f0", { signal: controller.signal }), error => error === reason);
      assert.equal(f.forgets(), 1);
    } finally { await f.core.destroy(); }
  }
  const f = await fixture(), failure = new Error("forget");
  const fs = { ...f.fs, async forget(...args: Parameters<typeof f.fs.forget>) { await f.fs.forget(...args); throw failure; } };
  try { await assert.rejects(statFusePath(fs, "/dir/f0"), error => error === failure); assert.equal(f.forgets(), 1); }
  finally { await f.core.destroy(); }
});

test("Node bridge stat, lstat and recursive readdir use complete metadata operations", async () => {
  const f = await fixture();
  const link = await f.core.symlink!(f.core.root, name("link"), name("/dir"));
  await f.core.forget(link.ino, 1);
  const bridge = createNodeFsBridge(f.fs);
  try {
    assert.equal((await bridge.stat("/dir/f0")).size, 1);
    assert.equal((await bridge.lstat("/link")).isSymbolicLink(), true);
    assert.deepEqual((await bridge.readdir("/", { recursive: true })).sort(), ["dir", "dir/f0", "dir/f1", "link"]);
    assert.deepEqual(f.calls, ["stat", "stat", "list-self", "list-child"]);
    assert.equal(f.legacy.includes("opendir"), false);
  } finally { await f.core.destroy(); }
});

test.each(["statChild", "readdirChild"] as const)("%s falls back only on ENOTSUP", async method => {
  const f = await fixture();
  const run = () => method === "statChild" ? statFusePath(f.fs, "/dir") : readFuseDirectory(f.fs, "/dir");
  try {
    for (const code of ["EACCES", "ENOENT", "EIO"] as const) {
      f.fs[method] = async () => { throw new FsError(code); };
      await assert.rejects(run(), { code, path: "/dir" });
      assert.deepEqual(f.legacy, []);
    }
    f.fs[method] = async () => { throw new FsError("ENOTSUP"); };
    await run();
    assert.ok(f.legacy.includes("lookup"));
  } finally { await f.core.destroy(); }
});

test.each(["statChild", "readdirChild"] as const)("%s getter cancellation prevents invocation", async method => {
  const f = await fixture(), controller = new AbortController(), reason = new Error("getter aborted");
  const operation = f.fs[method];
  Object.defineProperty(f.fs, method, { get() { controller.abort(reason); return operation; } });
  try {
    await assert.rejects(method === "statChild" ? statFusePath(f.fs, "/dir/f0", { signal: controller.signal })
      : readFuseDirectory(f.fs, "/dir/f0", { signal: controller.signal }), error => error === reason);
    assert.deepEqual(f.calls, []);
    assert.equal(f.forgets(), 1);
  } finally { await f.core.destroy(); }
});

test("wrappers preserve absent metadata capabilities", async () => {
  const core = createMemoryFuseFileSystem();
  const views = [scopeFuseFileSystem(core, () => {}, new AbortController().signal),
    createQuotaFuseFileSystem(core, {}), createDeviceFuseFileSystem(core), createReadOnlyFuseFileSystem(core),
    createMountFuseFileSystem([{ path: "/", core, readOnly: false }])];
  try {
    for (const view of views) {
      assert.equal(view.statChild, undefined);
      assert.equal(view.readdirChild, undefined);
    }
  } finally { for (const view of views) await view.destroy(); await core.destroy(); }
});
