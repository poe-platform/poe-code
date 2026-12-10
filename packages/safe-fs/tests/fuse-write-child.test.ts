import assert from "node:assert/strict";
import { test } from "vitest";
import { FsError, isFsError } from "../src/contracts/errors.js";
import type { FsOptions } from "../src/contracts/filesystem.js";
import type { FuseInode } from "../src/contracts/fuse.js";
import { toByteSource } from "../src/contracts/io.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { rootFuseFileSystem } from "../src/fs/fuse-rooted.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { readFuseFile, resolveFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

const name = (value: string) => new TextEncoder().encode(value);
async function fixture() {
  const core = createMemoryFuseFileSystem(), bytes = Uint8Array.of(1, 2, 3);
  await writeFuseFile(core, "/file", bytes, { mode: 0o640 });
  const directory = await core.mkdir!(core.root, name("dir"), 0o755);
  await core.forget(directory.ino, 1);
  const calls: Uint8Array[] = [], legacy: string[] = [];
  let forgets = 0;
  const fs = { ...core,
    async writeChild(parent: FuseInode, child: Uint8Array, input: Uint8Array, options: FsOptions & { mode?: number } = {}) {
      options.signal?.throwIfAborted();
      calls.push(input);
      let entry;
      try { entry = await core.lookup(parent, child, options); }
      catch (error) { if (!isFsError(error, "ENOENT")) throw error; }
      if (entry) {
        try {
          if (entry.attr.type !== "file") throw new FsError("ENOTSUP");
          const fh = await core.open(entry.ino, { ...options, access: "write" });
          try { await core.setattr!(entry.ino, { size: 0n }, fh, options); await core.write!(entry.ino, fh, 0n, input, options); }
          finally { await core.release(entry.ino, fh); }
        } finally { await core.forget(entry.ino, 1); }
      } else {
        const created = await core.create!(parent, child, { ...options, flag: "w", access: "write" });
        try { await core.write!(created.ino, created.fh, 0n, input, options); }
        finally { await core.release(created.ino, created.fh); await core.forget(created.ino, 1); }
      }
    },
    async lookup(...args: Parameters<typeof core.lookup>) { legacy.push("lookup"); return core.lookup(...args); },
    async open(...args: Parameters<typeof core.open>) { legacy.push("open"); return core.open(...args); },
    async create(...args: Parameters<NonNullable<typeof core.create>>) { legacy.push("create"); return core.create!(...args); },
    async write(...args: Parameters<NonNullable<typeof core.write>>) { legacy.push("write"); return core.write!(...args); },
    async forget(...args: Parameters<typeof core.forget>) { forgets++; return core.forget(...args); },
  };
  return { core, fs, bytes, calls, legacy, forgets: () => forgets };
}

test.each([0, 3, 4 * 1024 * 1024])("buffered %i-byte writes avoid final lookup and handles", async size => {
  const f = await fixture(), bytes = new Uint8Array(size).fill(7);
  try {
    await writeFuseFile(f.fs, "/file", bytes);
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.calls, [bytes]);
    assert.deepEqual(f.legacy, []);
    assert.equal(f.forgets(), 0);
    assert.deepEqual(await readFuseFile(f.core, "/file"), bytes);
  } finally { await f.core.destroy(); }
});

test("direct writes preserve existing inode/mode and apply creation mode to new files", async () => {
  const f = await fixture(), before = await resolveFusePath(f.core, "/file");
  try {
    await writeFuseFile(f.fs, "/file", Uint8Array.of(4), { mode: 0o700 });
    const after = await resolveFusePath(f.core, "/file");
    try { assert.equal(after.ino, before.ino); assert.equal(after.attr.mode! & 0o777, 0o640); }
    finally { await after.forget(); }
    await writeFuseFile(f.fs, "/dir/new", f.bytes, { mode: 0o600 });
    const created = await resolveFusePath(f.core, "/dir/new");
    try { assert.equal(created.attr.mode! & 0o777, 0o600); } finally { await created.forget(); }
    assert.deepEqual(f.legacy, ["lookup"]);
    assert.equal(f.forgets(), 1);
  } finally { await before.forget(); await f.core.destroy(); }
});

test("only pre-effect ENOTSUP falls back; failed or ambiguously committed writes never replay", async () => {
  const f = await fixture();
  try {
    const unsupported = { ...f.fs, async writeChild() { throw new FsError("ENOTSUP"); } };
    await writeFuseFile(unsupported, "/file", Uint8Array.of(4));
    assert.ok(f.legacy.includes("write"));
    f.legacy.length = 0;
    for (const code of ["EIO", "EAGAIN", "EACCES"] as const) {
      let calls = 0;
      const fs = { ...f.fs, async writeChild() { calls++; throw new FsError(code); } };
      await assert.rejects(writeFuseFile(fs, "/file", f.bytes), { code });
      assert.equal(calls, 1);
      assert.deepEqual(f.legacy, []);
    }
    const ambiguous = { ...f.fs, async writeChild(...args: Parameters<typeof f.fs.writeChild>) { await f.fs.writeChild(...args); throw new FsError("EIO"); } };
    await assert.rejects(writeFuseFile(ambiguous, "/file", Uint8Array.of(9)), { code: "EIO" });
    assert.deepEqual(await readFuseFile(f.core, "/file"), Uint8Array.of(9));
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.legacy, []);
  } finally { await f.core.destroy(); }
});

test("streams, larger buffers, append, exclusive, readwrite and flush retain their paths", async () => {
  const f = await fixture();
  try {
    await writeFuseFile(f.fs, "/file", new Uint8Array(4 * 1024 * 1024 + 1));
    await writeFuseFile(f.fs, "/file", toByteSource(f.bytes));
    await writeFuseFile(f.fs, "/file", f.bytes, { flag: "a" });
    await assert.rejects(writeFuseFile(f.fs, "/file", f.bytes, { flag: "wx" }), { code: "EEXIST" });
    await writeFuseFile(f.fs, "/file", f.bytes, { access: "readwrite" });
    await writeFuseFile(f.fs, "/file", f.bytes, { flush: true });
    assert.deepEqual(f.calls, []);
  } finally { await f.core.destroy(); }
});

test("symlink expansion, trailing slash and invalid mode cannot enter a direct save", async () => {
  const f = await fixture();
  try {
    for (const [child, target] of [["link", "/file"], ["alias", "/dir"]]) {
      const entry = await f.core.symlink!(f.core.root, name(child!), name(target!));
      await f.core.forget(entry.ino, 1);
    }
    await writeFuseFile(f.fs, "/link", Uint8Array.of(5));
    assert.equal(f.calls.length, 1);
    f.calls.length = 0;
    await writeFuseFile(f.fs, "/alias/new", f.bytes);
    await assert.rejects(writeFuseFile(f.fs, "/dir/", f.bytes), { code: "EISDIR" });
    await assert.rejects(writeFuseFile(f.fs, "/file", f.bytes, { mode: -1 }), { code: "EINVAL" });
    await assert.rejects(writeFuseFile(f.fs, "/../file", f.bytes, { root: f.fs.root }), { code: "EACCES" });
    assert.deepEqual(f.calls, []);
    await assert.rejects(writeFuseFile(f.fs, "/link", f.bytes, { noFollow: true }), { code: "ELOOP" });
  } finally { await f.core.destroy(); }
});

test("cancellation from the getter prevents dispatch; acknowledged success is not replayed", async () => {
  const f = await fixture(), controller = new AbortController(), reason = new Error("cancel");
  let invoked = 0;
  const cancelled = { ...f.fs, get writeChild() { controller.abort(reason); return async () => { invoked++; }; } };
  try {
    await assert.rejects(writeFuseFile(cancelled, "/dir/new", f.bytes, { signal: controller.signal }), error => error === reason);
    assert.equal(invoked, 0); assert.equal(f.forgets(), 1);
    const late = new AbortController();
    const committed = { ...f.fs, async writeChild(...args: Parameters<typeof f.fs.writeChild>) { await f.fs.writeChild(...args); late.abort(reason); } };
    await writeFuseFile(committed, "/file", Uint8Array.of(9), { signal: late.signal });
    assert.equal(f.calls.length, 1);
    assert.deepEqual(await readFuseFile(f.core, "/file"), Uint8Array.of(9));
  } finally { await f.core.destroy(); }
});

test.each(["scope", "quota", "mount", "devices"])("%s forwards eligible buffered writes through its guards", async kind => {
  const f = await fixture();
  const view = kind === "scope" ? scopeFuseFileSystem(f.fs, () => {}, new AbortController().signal, { creationMask: 0o077 })
    : kind === "quota" ? createQuotaFuseFileSystem(f.fs, { maxOpenFiles: 32, maxFileBytes: 8 * 1024 * 1024 })
    : kind === "mount" ? createMountFuseFileSystem([{ path: "/", core: f.fs, readOnly: false }])
    : createDeviceFuseFileSystem(f.fs);
  try {
    await writeFuseFile(view, "/new", f.bytes);
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.legacy, []);
    const entry = await resolveFusePath(f.core, "/new");
    try { if (kind === "scope") assert.equal(entry.attr.mode! & 0o777, 0o600); } finally { await entry.forget(); }
  } finally { await view.destroy(); await f.core.destroy(); }
});

test("production scope/mount/device/quota composition uses one bounded child save", async () => {
  const f = await fixture();
  const mount = createMountFuseFileSystem([{ path: "/", core: f.fs, readOnly: false }]);
  const devices = createDeviceFuseFileSystem(mount);
  const quota = createQuotaFuseFileSystem(devices, { maxOpenFiles: 32, maxFileBytes: 8 * 1024 * 1024 });
  const view = scopeFuseFileSystem(quota, () => {}, new AbortController().signal);
  try { await writeFuseFile(view, "/new", f.bytes); assert.equal(f.calls.length, 1); assert.deepEqual(f.legacy, []); }
  finally { await view.destroy(); await quota.destroy(); await devices.destroy(); await mount.destroy(); await f.core.destroy(); }
});

test("insufficient per-file and finite aggregate quota decline before effects and retain fallback", async () => {
  for (const limits of [{ maxFileBytes: 2 }, { maxBytes: 2 }]) {
    const f = await fixture(), view = createQuotaFuseFileSystem(f.fs, limits);
    try {
      await assert.rejects(writeFuseFile(view, "/file", f.bytes));
      assert.deepEqual(f.calls, []);
      assert.ok(f.legacy.includes("open"));
    } finally { await view.destroy(); await f.core.destroy(); }
  }
});

test("readonly, writable-root and synthetic name policies cannot be bypassed", async () => {
  const f = await fixture(), nested = createMemoryFuseFileSystem();
  const readonly = createReadOnlyFuseFileSystem(f.fs);
  const scoped = scopeFuseFileSystem(f.fs, () => {}, new AbortController().signal, { writableRoots: [] });
  const mount = createMountFuseFileSystem([{ path: "/", core: f.fs, readOnly: false }, { path: "/file/child", core: nested, readOnly: false }]);
  const devices = createDeviceFuseFileSystem(f.fs);
  try {
    await assert.rejects(writeFuseFile(readonly, "/file", f.bytes), { code: "EROFS" });
    await assert.rejects(writeFuseFile(scoped, "/file", f.bytes), { code: "EACCES" });
    await assert.rejects(writeFuseFile(mount, "/file", f.bytes), { code: "EISDIR" });
    await assert.rejects(writeFuseFile(devices, "/dev", f.bytes), { code: "EISDIR" });
    assert.deepEqual(f.calls, []);
  } finally { await readonly.destroy(); await scoped.destroy(); await mount.destroy(); await devices.destroy(); await f.core.destroy(); await nested.destroy(); }
});

test("a retained subtree declines direct writes after its child moves outside, without writableRoots", async () => {
  const f = await fixture(), root = await resolveFusePath(f.fs, "/dir");
  const sub = await f.core.mkdir!(root.ino, name("sub"), 0o755);
  await f.core.forget(sub.ino, 1);
  const rooted = rootFuseFileSystem(f.fs, root);
  const scoped = scopeFuseFileSystem(rooted, () => {}, new AbortController().signal);
  const parent = await resolveFusePath(scoped, "/sub");
  try {
    await f.core.rename!(root.ino, name("sub"), f.core.root, name("moved"));
    await assert.rejects(scoped.writeChild!(parent.ino, name("escaped"), f.bytes), { code: "ENOTSUP" });
    assert.deepEqual(f.calls, []);
    await assert.rejects(readFuseFile(f.core, "/moved/escaped"), { code: "ENOENT" });
  } finally { await parent.forget(); await scoped.destroy(); await root.forget(); await f.core.destroy(); }
});

test.each(["scope", "quota", "mount", "devices"])("%s declines mutation binding guards before direct dispatch", async kind => {
  const f = await fixture();
  const view = kind === "scope" ? scopeFuseFileSystem(f.fs, () => {}, new AbortController().signal)
    : kind === "quota" ? createQuotaFuseFileSystem(f.fs, {})
    : kind === "mount" ? createMountFuseFileSystem([{ path: "/", core: f.fs, readOnly: false }])
    : createDeviceFuseFileSystem(f.fs);
  try {
    for (const guard of [{ ancestors: [] }, { entries: [] }]) {
      await assert.rejects(view.writeChild!(view.root, name("new"), f.bytes, { ...guard, mode: 0o600 }), { code: "ENOTSUP" });
    }
    assert.deepEqual(f.calls, []);
  } finally { await view.destroy(); await f.core.destroy(); }
});

test("buffered input keeps a snapshot before asynchronous parent traversal", async () => {
  const f = await fixture(), input = Uint8Array.of(7);
  const fs = { ...f.fs, async lookup(...args: Parameters<typeof f.fs.lookup>) { input[0] = 9; return f.fs.lookup(...args); } };
  try {
    await writeFuseFile(fs, "/dir/new", input);
    assert.deepEqual(await readFuseFile(f.core, "/dir/new"), Uint8Array.of(7));
  } finally { await f.core.destroy(); }
});

test("write eligibility uses the same captured flag as the actual open", async () => {
  const f = await fixture();
  let reads = 0;
  const options = { get flag(): "a" | "w" { return reads++ === 0 ? "a" : "w"; } };
  try {
    await writeFuseFile(f.fs, "/file", f.bytes, options);
    assert.deepEqual(await readFuseFile(f.core, "/file"), Uint8Array.of(1, 2, 3, 1, 2, 3));
    assert.equal(reads, 1);
    assert.deepEqual(f.calls, []);
  } finally { await f.core.destroy(); }
});
