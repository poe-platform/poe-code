import assert from "node:assert/strict";
import { test } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import type { FsOptions } from "../src/contracts/filesystem.js";
import type { FuseInode } from "../src/contracts/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { readFuseFile, readFuseFileStream, resolveFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

async function fixture() {
  const core = createMemoryFuseFileSystem(), bytes = Uint8Array.of(1, 2, 3);
  await writeFuseFile(core, "/file", bytes);
  const calls: number[] = [];
  let opens = 0, forgets = 0;
  const fs = { ...core,
    async readAll(ino: FuseInode, maxBytes: number, options: FsOptions = {}) {
      options.signal?.throwIfAborted();
      await core.getattr(ino, undefined, options);
      calls.push(maxBytes);
      if (bytes.length > maxBytes) throw new FsError("EFBIG");
      return bytes;
    },
    async open(...args: Parameters<typeof core.open>) { opens++; return core.open(...args); },
    async openSnapshot(...args: Parameters<NonNullable<typeof core.openSnapshot>>) { opens++; return core.openSnapshot!(...args); },
    async forget(...args: Parameters<typeof core.forget>) { forgets++; return core.forget(...args); },
  };
  return { core, fs, bytes, calls, counts: () => ({ opens, forgets }) };
}

test("bounded whole-file reads use one retained-inode operation without acquiring a descriptor", async () => {
  const f = await fixture();
  try {
    const actual = await readFuseFile(f.fs, "/file", { maxBytes: 3 });
    assert.deepEqual(actual, f.bytes);
    assert.deepEqual(f.calls, [3]);
    assert.deepEqual(f.counts(), { opens: 0, forgets: 1 });
    f.bytes[0] = 9;
    assert.deepEqual(actual, Uint8Array.of(1, 2, 3));
    await assert.rejects(readFuseFile(f.fs, "/file", { maxBytes: 2 }), { code: "EFBIG" });
    assert.equal(f.counts().opens, 0);
    assert.equal(f.counts().forgets, 2);
  } finally { await f.core.destroy(); }
});

test.each(["scope", "readonly", "quota", "mount", "devices", "overlay"])("bounded reads retain %s view ownership and byte admission", async kind => {
  const f = await fixture(), upper = createMemoryFuseFileSystem();
  const view = kind === "scope" ? scopeFuseFileSystem(f.fs, () => {}, new AbortController().signal)
    : kind === "readonly" ? createReadOnlyFuseFileSystem(f.fs)
    : kind === "quota" ? createQuotaFuseFileSystem(f.fs, { maxOpenFiles: 0, maxFileBytes: 3 })
    : kind === "mount" ? createMountFuseFileSystem([{ path: "/", core: f.fs, readOnly: true }])
    : kind === "devices" ? createDeviceFuseFileSystem(f.fs)
    : createOverlayFuseFileSystem({ upper, lower: f.fs });
  try {
    assert.deepEqual(await readFuseFile(view, "/file", { maxBytes: 5 }), f.bytes);
    assert.deepEqual(f.calls, [kind === "quota" ? 3 : 5]);
    assert.equal(f.counts().opens, 0);
    await assert.rejects(view.readAll!(upper.root, 3), { code: "EBADF" });
  } finally { await view.destroy(); await f.core.destroy(); await upper.destroy(); }
});

test("bounded read errors and cancellation release lookup ownership without fallback", async () => {
  for (const code of ["EACCES", "EFBIG", "EIO"] as const) {
    const f = await fixture();
    try {
      const fs = { ...f.fs, async readAll() { throw new FsError(code); } };
      await assert.rejects(readFuseFile(fs, "/file", { maxBytes: 3 }), { code });
      assert.deepEqual(f.counts(), { opens: 0, forgets: 1 });
    } finally { await f.core.destroy(); }
  }
  const f = await fixture(), controller = new AbortController(), reason = new Error("cancel after read");
  try {
    const fs = { ...f.fs, async readAll() { controller.abort(reason); return f.bytes; } };
    await assert.rejects(readFuseFile(fs, "/file", { maxBytes: 3, signal: controller.signal }), error => error === reason);
    assert.deepEqual(f.counts(), { opens: 0, forgets: 1 });
  } finally { await f.core.destroy(); }
});

test("unsupported, streaming and readwrite calls retain their existing handle behavior", async () => {
  const f = await fixture();
  try {
    const unsupported = { ...f.fs, async readAll() { throw new FsError("ENOTSUP"); } };
    assert.deepEqual(await readFuseFile(unsupported, "/file", { maxBytes: 3 }), f.bytes);
    assert.deepEqual(await readFuseFile(f.fs, "/file"), f.bytes);
    assert.deepEqual(await readFuseFile(f.fs, "/file", { maxBytes: 3, access: "readwrite" }), f.bytes);
    const chunks = [];
    for await (const chunk of readFuseFileStream(f.fs, "/file", { maxBytes: 3 })) chunks.push(...chunk);
    assert.deepEqual(chunks, [...f.bytes]);
    assert.deepEqual(f.calls, [Infinity]);
    assert.equal(f.counts().opens, 3);
  } finally { await f.core.destroy(); }
});

test("invalid whole-file results and byte overflow never trigger descriptor fallback", async () => {
  const f = await fixture();
  try {
    for (const result of [undefined, null, {}, new Uint16Array(1)]) {
      const fs = { ...f.fs, async readAll() { return result as Uint8Array; } };
      await assert.rejects(readFuseFile(fs, "/file", { maxBytes: 3 }), { code: "EIO" });
    }
    const oversized = { ...f.fs, async readAll() { return new Uint8Array(4); } };
    await assert.rejects(readFuseFile(oversized, "/file", { maxBytes: 3 }), { code: "EFBIG" });
    assert.deepEqual(f.counts(), { opens: 0, forgets: 5 });
    for (const maxBytes of [-1, NaN, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await assert.rejects(readFuseFile(f.fs, "/file", { maxBytes }), { code: "EINVAL" });
    }
    assert.deepEqual(f.calls, []);
    await assert.rejects(readFuseFile(f.fs, "/file", { maxBytes: 0 }), { code: "EFBIG" });
    assert.deepEqual(f.calls, [0]);
  } finally { await f.core.destroy(); }
});

test("quota bounds are passed before content is read and cannot be bypassed by the provider", async () => {
  const f = await fixture(), limited = createQuotaFuseFileSystem(f.fs, { maxFileBytes: 2 });
  try {
    await assert.rejects(readFuseFile(limited, "/file", { maxBytes: 10 }), { code: "EFBIG" });
    assert.deepEqual(f.calls, [2]);
    const invalid = createQuotaFuseFileSystem({ ...f.fs, async readAll() { return new Uint8Array(3); } }, { maxFileBytes: 2 });
    try { await assert.rejects(readFuseFile(invalid, "/file", { maxBytes: 10 }), { code: "EFBIG" }); }
    finally { await invalid.destroy(); }
  } finally { await limited.destroy(); await f.core.destroy(); }
});

test("bounded reads keep shared symlink resolution and explicit confinement", async () => {
  const f = await fixture();
  try {
    const entry = await f.core.symlink!(f.core.root, new TextEncoder().encode("link"), new TextEncoder().encode("/file"));
    await f.core.forget(entry.ino, 1);
    assert.deepEqual(await readFuseFile(f.fs, "/link", { maxBytes: 3 }), f.bytes);
    await assert.rejects(readFuseFile(f.fs, "/link", { maxBytes: 3, noFollow: true }), { code: "ELOOP" });
    const held = await resolveFusePath(f.fs, "/file");
    await held.forget();
    const inside = await f.core.mkdir!(f.core.root, new TextEncoder().encode("inside"), 0o755);
    const escape = await f.core.symlink!(inside.ino, new TextEncoder().encode("escape"), new TextEncoder().encode("../file"));
    await f.core.forget(escape.ino, 1);
    try {
      await assert.rejects(readFuseFile(f.fs, "/escape", { root: inside.ino, maxBytes: 3 }), { code: "EACCES" });
      await assert.rejects(readFuseFile(f.fs, "/../file", { root: inside.ino, maxBytes: 3 }), { code: "EACCES" });
    } finally { await f.core.forget(inside.ino, 1); }
    assert.equal(f.calls.length, 1);
  } finally { await f.core.destroy(); }
});

test("default whole-file reads use provider bounds and fall back only before content admission", async () => {
  const f = await fixture();
  let attempts = 0;
  try {
    assert.deepEqual(await readFuseFile(f.fs, "/file"), f.bytes);
    assert.deepEqual(f.calls, [Infinity]);
    assert.equal(f.counts().opens, 0);
    const bounded = { ...f.fs, async readAll(_ino: FuseInode, maxBytes: number) {
      attempts++;
      if (f.bytes.length > maxBytes) throw new FsError("EFBIG");
      // This provider supports a complete image only up to two bytes.
      if (f.bytes.length > 2) throw new FsError("ENOTSUP");
      return f.bytes;
    } };
    assert.deepEqual(await readFuseFile(bounded, "/file"), f.bytes);
    assert.equal(f.counts().opens, 1);
    await assert.rejects(readFuseFile(bounded, "/file", { maxBytes: 2 }), { code: "EFBIG" });
    assert.equal(f.counts().opens, 1);
    assert.equal(attempts, 2);
  } finally { await f.core.destroy(); }
});

test("scope cancellation after a bounded read still drains lookup cleanup", async () => {
  const f = await fixture(), controller = new AbortController(), reason = new Error("scope ended");
  let entered!: () => void, complete!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const pending = new Promise<void>(resolve => { complete = resolve; });
  const view = scopeFuseFileSystem({ ...f.fs, async readAll() { entered(); await pending; return f.bytes; } }, () => {}, controller.signal);
  try {
    const read = readFuseFile(view, "/file", { maxBytes: 3 });
    await ready;
    controller.abort(reason);
    complete();
    await assert.rejects(read, error => error === reason);
    assert.deepEqual(f.counts(), { opens: 0, forgets: 1 });
  } finally { complete(); await view.destroy(); await f.core.destroy(); }
});

test("views do not advertise whole-file reads when no backing provides them", async () => {
  const core = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  delete core.readAll;
  delete lower.readAll;
  const views = [
    scopeFuseFileSystem(core, () => {}, new AbortController().signal),
    createReadOnlyFuseFileSystem(core),
    createQuotaFuseFileSystem(core, {}),
    createMountFuseFileSystem([{ path: "/", core, readOnly: false }]),
    createDeviceFuseFileSystem(core),
    createOverlayFuseFileSystem({ upper: core, lower }),
  ];
  try { for (const view of views) assert.equal(view.readAll, undefined); }
  finally { for (const view of views) await view.destroy(); await core.destroy(); await lower.destroy(); }
});
