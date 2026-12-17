import assert from "node:assert/strict";
import { test } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import type { FsOptions } from "../src/contracts/filesystem.js";
import type { FuseInode } from "../src/contracts/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { readFuseFile, readFuseFileStream, writeFuseFile } from "../src/fs/fuse-runtime.js";

const name = (value: string) => new TextEncoder().encode(value);

async function fixture() {
  const core = createMemoryFuseFileSystem(), bytes = Uint8Array.of(1, 2, 3);
  await writeFuseFile(core, "/file", bytes);
  const directory = await core.mkdir!(core.root, name("dir"), 0o755);
  await core.forget(directory.ino, 1);
  await writeFuseFile(core, "/dir/file", bytes);
  const calls: number[] = [], lookups: string[] = [];
  let opens = 0, forgets = 0, reads = 0;
  const fs = { ...core,
    async readChild(parent: FuseInode, child: Uint8Array, maxBytes: number, controls: FsOptions = {}) {
      controls.signal?.throwIfAborted();
      calls.push(maxBytes);
      const entry = await core.lookup(parent, child, controls);
      try {
        if (entry.attr.type !== "file") throw new FsError("ENOTSUP");
        await core.access(entry.ino, 4, controls);
        if (bytes.length > maxBytes) throw new FsError("EFBIG");
        return bytes;
      } finally { await core.forget(entry.ino, 1); }
    },
    async readAll(ino: FuseInode, maxBytes: number) {
      reads++;
      await core.getattr(ino);
      if (bytes.length > maxBytes) throw new FsError("EFBIG");
      return bytes;
    },
    async lookup(...args: Parameters<typeof core.lookup>) { lookups.push(new TextDecoder().decode(args[1])); return core.lookup(...args); },
    async open(...args: Parameters<typeof core.open>) { opens++; return core.open(...args); },
    async openSnapshot(...args: Parameters<NonNullable<typeof core.openSnapshot>>) { opens++; return core.openSnapshot!(...args); },
    async forget(...args: Parameters<typeof core.forget>) { forgets++; return core.forget(...args); },
  };
  return { core, fs, bytes, calls, lookups, counts: () => ({ opens, forgets, reads }) };
}

test("whole-file reads consume the final name without acquiring a leaf inode or descriptor", async () => {
  const f = await fixture();
  try {
    const result = await readFuseFile(f.fs, "/file", { maxBytes: 3 });
    assert.deepEqual(result, f.bytes);
    assert.deepEqual(await readFuseFile(f.fs, "/file"), f.bytes);
    assert.deepEqual(f.calls, [3, Infinity]);
    assert.deepEqual(f.lookups, []);
    assert.deepEqual(f.counts(), { opens: 0, forgets: 0, reads: 0 });
    f.bytes[0] = 9;
    assert.deepEqual(result, Uint8Array.of(1, 2, 3));
  } finally { await f.core.destroy(); }
});

test("direct child reads retain and release only the ancestor chain", async () => {
  const f = await fixture();
  try {
    assert.deepEqual(await readFuseFile(f.fs, "/dir/file", { maxBytes: 3 }), f.bytes);
    assert.deepEqual(f.lookups, ["dir"]);
    assert.deepEqual(f.counts(), { opens: 0, forgets: 1, reads: 0 });
  } finally { await f.core.destroy(); }
});

test("only ENOTSUP falls back to ordinary lookup and retained-inode read", async () => {
  const f = await fixture();
  try {
    const unsupported = { ...f.fs, async readChild() { throw new FsError("ENOTSUP"); } };
    assert.deepEqual(await readFuseFile(unsupported, "/dir/file"), f.bytes);
    assert.deepEqual(f.lookups, ["dir", "file"]);
    assert.deepEqual(f.counts(), { opens: 0, forgets: 2, reads: 1 });
    for (const code of ["ENOENT", "EAGAIN", "EACCES", "EFBIG", "EIO"] as const) {
      const fs = { ...f.fs, async readChild() { throw new FsError(code); } };
      await assert.rejects(readFuseFile(fs, "/dir/file"), { code, path: "/dir/file" });
    }
    assert.deepEqual(f.counts(), { opens: 0, forgets: 7, reads: 1 });
  } finally { await f.core.destroy(); }
});

test("invalid direct results and byte limits do not retry through lookup", async () => {
  const f = await fixture();
  try {
    for (const result of [undefined, null, {}, new Uint16Array(1)]) {
      const fs = { ...f.fs, async readChild() { return result as Uint8Array; } };
      await assert.rejects(readFuseFile(fs, "/dir/file", { maxBytes: 3 }), { code: "EIO" });
    }
    const oversized = { ...f.fs, async readChild() { return new Uint8Array(4); } };
    await assert.rejects(readFuseFile(oversized, "/dir/file", { maxBytes: 3 }), { code: "EFBIG" });
    await assert.rejects(readFuseFile(f.fs, "/dir/file", { maxBytes: 0 }), { code: "EFBIG" });
    for (const maxBytes of [-1, NaN, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await assert.rejects(readFuseFile(f.fs, "/file", { maxBytes }), { code: "EINVAL" });
    }
    assert.deepEqual(f.calls, [0]);
    assert.deepEqual(f.counts(), { opens: 0, forgets: 6, reads: 0 });
  } finally { await f.core.destroy(); }
});

test("cancellation from the capability getter or after bytes drains ancestor ownership", async () => {
  for (const getter of [false, true]) {
    const f = await fixture(), controller = new AbortController(), reason = new Error("cancelled");
    let calls = 0;
    const fs = { ...f.fs, get readChild() {
      if (getter) controller.abort(reason);
      return async () => { calls++; controller.abort(reason); return f.bytes; };
    } };
    try {
      await assert.rejects(readFuseFile(fs, "/dir/file", { signal: controller.signal }), error => error === reason);
      assert.equal(calls, getter ? 0 : 1);
      assert.deepEqual(f.counts(), { opens: 0, forgets: 1, reads: 0 });
    } finally { await f.core.destroy(); }
  }
});

test("ancestor cleanup failure after direct bytes remains observable and is attempted once", async () => {
  const f = await fixture(), failure = new Error("forget failed");
  const fs = { ...f.fs, async forget(...args: Parameters<typeof f.fs.forget>) { await f.fs.forget(...args); throw failure; } };
  try {
    await assert.rejects(readFuseFile(fs, "/dir/file"), error => error === failure);
    assert.deepEqual(f.calls, [Infinity]);
    assert.deepEqual(f.counts(), { opens: 0, forgets: 1, reads: 0 });
  } finally { await f.core.destroy(); }
});

test("symlink expansion, trailing slashes, streams and readwrite preserve existing semantics", async () => {
  const f = await fixture();
  try {
    for (const [child, target] of [["link", "/file"], ["alias", "/dir"]]) {
      const entry = await f.core.symlink!(f.core.root, name(child!), name(target!));
      await f.core.forget(entry.ino, 1);
    }
    assert.deepEqual(await readFuseFile(f.fs, "/link"), f.bytes);
    assert.deepEqual(f.calls, [Infinity]);
    f.calls.length = 0;
    assert.deepEqual(await readFuseFile(f.fs, "/alias/file"), f.bytes);
    await assert.rejects(readFuseFile(f.fs, "/dir/"), { code: "EISDIR" });
    assert.deepEqual(await readFuseFile(f.fs, "/file", { access: "readwrite" }), f.bytes);
    const chunks = [];
    for await (const chunk of readFuseFileStream(f.fs, "/file", { maxBytes: 3 })) chunks.push(...chunk);
    assert.deepEqual(chunks, [...f.bytes]);
    assert.deepEqual(f.calls, [3]);
    await assert.rejects(readFuseFile(f.fs, "/link", { noFollow: true }), { code: "ELOOP" });
    await assert.rejects(readFuseFile(f.fs, "/../file", { root: f.fs.root }), { code: "EACCES" });
  } finally { await f.core.destroy(); }
});

test.each(["scope", "readonly", "quota", "mount", "devices"])("direct child reads retain %s ownership and admission", async kind => {
  const f = await fixture(), foreign = createMemoryFuseFileSystem();
  const view = kind === "scope" ? scopeFuseFileSystem(f.fs, () => {}, new AbortController().signal)
    : kind === "readonly" ? createReadOnlyFuseFileSystem(f.fs)
    : kind === "quota" ? createQuotaFuseFileSystem(f.fs, { maxOpenFiles: 0, maxFileBytes: 3 })
    : kind === "mount" ? createMountFuseFileSystem([{ path: "/", core: f.fs, readOnly: true }])
    : createDeviceFuseFileSystem(f.fs);
  try {
    assert.deepEqual(await readFuseFile(view, "/dir/file", { maxBytes: 5 }), f.bytes);
    assert.deepEqual(f.calls, [kind === "quota" ? 3 : 5]);
    assert.equal(f.counts().reads, 0);
    await assert.rejects(view.readChild!(foreign.root, name("file"), 3), { code: "EBADF" });
  } finally { await view.destroy(); await f.core.destroy(); await foreign.destroy(); }
});

test("quota lowers the child-read bound before fetching and rejects provider overflow", async () => {
  const f = await fixture(), view = createQuotaFuseFileSystem(f.fs, { maxFileBytes: 2 });
  try {
    await assert.rejects(readFuseFile(view, "/file", { maxBytes: 10 }), { code: "EFBIG" });
    assert.deepEqual(f.calls, [2]);
    const invalid = createQuotaFuseFileSystem({ ...f.fs, async readChild() { return f.bytes; } }, { maxFileBytes: 2 });
    try { await assert.rejects(readFuseFile(invalid, "/file"), { code: "EFBIG" }); }
    finally { await invalid.destroy(); }
  } finally { await view.destroy(); await f.core.destroy(); }
});

test("mount and device synthetic names cannot expose shadowed backing content", async () => {
  const f = await fixture(), nested = createMemoryFuseFileSystem();
  await writeFuseFile(f.core, "/dev", f.bytes);
  const mount = createMountFuseFileSystem([{ path: "/", core: f.fs, readOnly: false }, { path: "/file/child", core: nested, readOnly: false }]);
  const devices = createDeviceFuseFileSystem(f.fs);
  try {
    await assert.rejects(mount.readChild!(mount.root, name("file"), 3), { code: "ENOTSUP" });
    await assert.rejects(devices.readChild!(devices.root, name("dev"), 3), { code: "ENOTSUP" });
    await assert.rejects(readFuseFile(mount, "/file"), { code: "EISDIR" });
    await assert.rejects(readFuseFile(devices, "/dev"), { code: "EISDIR" });
    assert.deepEqual(f.calls, []);
  } finally { await mount.destroy(); await devices.destroy(); await f.core.destroy(); await nested.destroy(); }
});

test("views omit direct child reads when the backing lacks them", async () => {
  const core = createMemoryFuseFileSystem();
  const views = [scopeFuseFileSystem(core, () => {}, new AbortController().signal), createReadOnlyFuseFileSystem(core),
    createQuotaFuseFileSystem(core, {}), createMountFuseFileSystem([{ path: "/", core, readOnly: false }]), createDeviceFuseFileSystem(core)];
  try { for (const view of views) assert.equal(view.readChild, undefined); }
  finally { for (const view of views) await view.destroy(); await core.destroy(); }
});

test.each(["scope", "quota", "mount", "devices"])("%s retains the parent until a cancelled child read settles", async kind => {
  const f = await fixture(), controller = new AbortController(), reason = new Error("stop read");
  let entered!: () => void, complete!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const pending = new Promise<void>(resolve => { complete = resolve; });
  const backing = { ...f.fs, async readChild() { entered(); await pending; return f.bytes; } };
  const view = kind === "scope" ? scopeFuseFileSystem(backing, () => {}, new AbortController().signal)
    : kind === "quota" ? createQuotaFuseFileSystem(backing, {})
    : kind === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: true }])
    : createDeviceFuseFileSystem(backing);
  try {
    const reading = readFuseFile(view, "/dir/file", { signal: controller.signal });
    await ready;
    assert.equal(f.counts().forgets, 0);
    controller.abort(reason);
    complete();
    await assert.rejects(reading, error => error === reason);
    assert.equal(f.counts().forgets, 1);
  } finally { complete(); await view.destroy(); await f.core.destroy(); }
});

test("a backing device directory forwards ordinary names but declines its synthetic children", async () => {
  const f = await fixture();
  const directory = await f.core.mkdir!(f.core.root, name("dev"), 0o755);
  await f.core.forget(directory.ino, 1);
  await writeFuseFile(f.core, "/dev/null", f.bytes);
  await writeFuseFile(f.core, "/dev/other", f.bytes);
  const view = createDeviceFuseFileSystem(f.fs);
  try {
    const held = await view.lookup(view.root, name("dev"));
    try { await assert.rejects(view.readChild!(held.ino, name("null"), 3), { code: "ENOTSUP" }); }
    finally { await view.forget(held.ino, 1); }
    assert.deepEqual(f.calls, []);
    assert.deepEqual(await readFuseFile(view, "/dev/other"), f.bytes);
    assert.deepEqual(f.calls, [Infinity]);
  } finally { await view.destroy(); await f.core.destroy(); }
});


test("streaming tiny files uses one bounded child read without a leaf handle", async () => {
  const f = await fixture();
  try {
    const chunks = [];
    for await (const chunk of readFuseFileStream(f.fs, "/dir/file")) chunks.push(...chunk);
    assert.deepEqual(chunks, [...f.bytes]);
    assert.deepEqual(f.calls, [65536]);
    assert.deepEqual(f.lookups, ["dir"]);
    assert.deepEqual(f.counts(), { opens: 0, forgets: 1, reads: 0 });
  } finally { await f.core.destroy(); }
});

test("streaming child overflow falls back within the same traversal and preserves chunk bounds", async () => {
  const f = await fixture();
  try {
    const chunks = [];
    for await (const chunk of readFuseFileStream(f.fs, "/dir/file", { chunkSize: 2 })) chunks.push([...chunk]);
    assert.deepEqual(chunks, [[1, 2], [3]]);
    assert.deepEqual(f.calls, [2]);
    assert.deepEqual(f.lookups, ["dir", "file"]);
    assert.equal(f.counts().forgets, 2);
    await assert.rejects(async () => {
      for await (const chunk of readFuseFileStream(f.fs, "/file", { maxBytes: 2 })) void chunk;
    }, { code: "EFBIG" });
  } finally { await f.core.destroy(); }
});

test("streaming direct reads propagate provider failures without opening a handle", async () => {
  for (const code of ["ENOENT", "EAGAIN", "EACCES", "EIO"] as const) {
    const f = await fixture();
    try {
      const fs = { ...f.fs, async readChild() { throw new FsError(code); } };
      await assert.rejects(readFuseFileStream(fs, "/dir/file").next(), { code, path: "/dir/file" });
      assert.deepEqual(f.counts(), { opens: 0, forgets: 1, reads: 0 });
    } finally { await f.core.destroy(); }
  }
});

test("stream ranges bypass whole-child reads", async () => {
  const f = await fixture();
  try {
    const chunks = [];
    for await (const chunk of readFuseFileStream(f.fs, "/file", { start: 1, endExclusive: 2 })) chunks.push(...chunk);
    assert.deepEqual(chunks, [2]);
    assert.deepEqual(f.calls, []);
  } finally { await f.core.destroy(); }
});

test("returning during a child read aborts it and drains ancestor ownership", async () => {
  const f = await fixture();
  let entered!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const fs = { ...f.fs, async readChild(_parent: FuseInode, _name: Uint8Array, _max: number, controls: FsOptions = {}): Promise<Uint8Array> {
    entered();
    return new Promise((_resolve, reject) => {
      controls.signal!.addEventListener("abort", () => reject(controls.signal!.reason), { once: true });
    });
  } };
  try {
    const stream = readFuseFileStream(fs, "/dir/file");
    const pending = stream.next();
    await ready;
    assert.equal(f.counts().forgets, 0);
    await stream.return(undefined);
    assert.equal((await pending).done, true);
    assert.deepEqual(f.counts(), { opens: 0, forgets: 1, reads: 0 });
  } finally { await f.core.destroy(); }
});

test("streaming child reads preserve quota limits", async () => {
  const f = await fixture(), view = createQuotaFuseFileSystem(f.fs, { maxFileBytes: 2 });
  try {
    await assert.rejects(async () => {
      for await (const chunk of readFuseFileStream(view, "/file")) void chunk;
    }, { code: "EFBIG" });
  } finally { await view.destroy(); await f.core.destroy(); }
});


test("streaming an empty child yields no chunks and copies nonempty child buffers", async () => {
  const f = await fixture();
  try {
    const fs = { ...f.fs, async readChild() { return new Uint8Array(); } };
    assert.deepEqual(await readFuseFileStream(fs, "/file").next(), { done: true, value: undefined });
    const stream = readFuseFileStream(f.fs, "/file");
    const first = await stream.next();
    f.bytes[0] = 9;
    assert.deepEqual(first.value, Uint8Array.of(1, 2, 3));
    await stream.return(undefined);
  } finally { await f.core.destroy(); }
});


test("streaming child reads use the intrinsic byte extent", async () => {
  const f = await fixture();
  try {
    Object.defineProperty(f.bytes, "byteLength", { value: 0 });
    const stream = readFuseFileStream(f.fs, "/file");
    assert.deepEqual((await stream.next()).value, Uint8Array.of(1, 2, 3));
    await stream.return(undefined);
  } finally { await f.core.destroy(); }
});
