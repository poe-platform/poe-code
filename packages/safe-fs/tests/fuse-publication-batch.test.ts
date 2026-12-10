import assert from "node:assert/strict";
import { test } from "vitest";
import type { FuseBatchFile, FuseFileSystem } from "../src/contracts/fuse.js";
import { toByteSource } from "../src/contracts/io.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";

const bytes = (text: string) => new TextEncoder().encode(text);
const file = (fs: FuseFileSystem, name: string, text = name): FuseBatchFile =>
  ({ parent: fs.root, name: bytes(name), source: toByteSource(text), expected: null });

for (const wrapper of ["memory", "scope", "mount", "devices", "overlay"] as const) {
  test(`${wrapper}: batch commits across parents with ordered references and independent old handles`, async () => {
    const memory = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    const fs = wrapper === "memory" ? memory : wrapper === "scope"
      ? scopeFuseFileSystem(memory, () => {}, new AbortController().signal)
      : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }])
      : wrapper === "devices" ? createDeviceFuseFileSystem(memory)
      : createOverlayFuseFileSystem({ upper: memory, lower });
    try {
      await writeFuseFile(fs, "/first", bytes("old"));
      const old = await fs.lookup(fs.root, bytes("first")), fh = await fs.open(old.ino);
      const directory = await fs.mkdir!(fs.root, bytes("dir"), 0o755);
      const outputs = await fs.publishBatch!([
        { ...file(fs, "first", "new"), expected: old.attr.revision!, mode: 0o640, atimeNs: 11n, mtimeNs: 12n },
        { ...file(fs, "second"), parent: directory.ino },
      ]);
      assert.equal(outputs.length, 2);
      assert.notEqual(outputs[0]!.ino, old.ino);
      assert.equal(outputs[0]!.attr.mode! & 0o777, 0o640);
      assert.equal(outputs[0]!.attr.atimeNs, 11n);
      assert.equal(outputs[0]!.attr.mtimeNs, 12n);
      assert.deepEqual(await readFuseFile(fs, "/first"), bytes("new"));
      assert.deepEqual(await readFuseFile(fs, "/dir/second"), bytes("second"));
      await fs.forget(old.ino, 1);
      assert.deepEqual(await fs.read(old.ino, fh, 0n, 20), bytes("old"));
      await fs.release(old.ino, fh);
      await assert.rejects(fs.getattr(old.ino), { code: "EBADF" });
      const fresh = outputs[1]!, freshHandle = await fs.open(fresh.ino);
      for (const output of outputs) await fs.forget(output.ino, 1);
      assert.deepEqual(await fs.read(fresh.ino, freshHandle, 0n, 20), bytes("second"));
      await fs.release(fresh.ino, freshHandle);
      await assert.rejects(fs.getattr(fresh.ino), { code: "EBADF" });
      await fs.forget(directory.ino, 1);
    } finally { await fs.destroy(); if (fs !== memory) await memory.destroy(); await lower.destroy(); }
  });

  test(`${wrapper}: later source failure leaves every destination unchanged`, async () => {
    const memory = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    const fs = wrapper === "memory" ? memory : wrapper === "scope"
      ? scopeFuseFileSystem(memory, () => {}, new AbortController().signal)
      : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }])
      : wrapper === "devices" ? createDeviceFuseFileSystem(memory)
      : createOverlayFuseFileSystem({ upper: memory, lower });
    try {
      await writeFuseFile(fs, "/first", bytes("old"));
      const old = await fs.lookup(fs.root, bytes("first"));
      const failure = new Error("later source");
      let closed = 0;
      const source = (async function* () {
        try {
          assert.deepEqual(await readFuseFile(fs, "/first"), bytes("old"));
          yield bytes("partial");
          throw failure;
        } finally { closed++; }
      })();
      await assert.rejects(fs.publishBatch!([
        { ...file(fs, "first", "new"), expected: old.attr.revision! },
        { ...file(fs, "second"), source },
      ]), error => error === failure);
      assert.equal(closed, 1);
      assert.deepEqual(await readFuseFile(fs, "/first"), bytes("old"));
      await assert.rejects(fs.lookup(fs.root, bytes("second")), { code: "ENOENT" });
    } finally { await fs.destroy(); if (fs !== memory) await memory.destroy(); await lower.destroy(); }
  });

  test.each(["preabort", "active", "destroy"] as const)(`${wrapper}: batch %s cancellation retires private work`, async outcome => {
    const memory = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    const fs = wrapper === "memory" ? memory : wrapper === "scope"
      ? scopeFuseFileSystem(memory, () => {}, new AbortController().signal)
      : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }])
      : wrapper === "devices" ? createDeviceFuseFileSystem(memory)
      : createOverlayFuseFileSystem({ upper: memory, lower });
    const controller = new AbortController();
    let begin!: () => void, acquired = 0, closed = 0;
    const started = new Promise<void>(resolve => { begin = resolve; });
    const source = { [Symbol.asyncIterator]() {
      acquired++;
      return {
        next() { begin(); return new Promise<IteratorResult<Uint8Array>>(() => {}); },
        async return() { closed++; return { done: true as const, value: undefined }; },
      };
    } };
    try {
      if (outcome === "preabort") controller.abort(false);
      const pending = fs.publishBatch!([file(fs, "a"), { ...file(fs, "b"), source }], { signal: controller.signal });
      const rejected = assert.rejects(pending, outcome === "destroy" ? { code: "EBADF" } : error => error === false);
      if (outcome !== "preabort") {
        await started;
        if (outcome === "destroy") await fs.destroy(); else controller.abort(false);
      }
      await rejected;
      assert.equal(acquired, outcome === "preabort" ? 0 : 1);
      assert.equal(closed, outcome === "preabort" ? 0 : 1);
      if (outcome !== "destroy" || fs !== memory) await assert.rejects(memory.lookup(memory.root, bytes("a")), { code: "ENOENT" });
    } finally { await fs.destroy(); if (fs !== memory) await memory.destroy(); await lower.destroy(); }
  });
}

test("batch validates all targets and sources before acquiring the first producer", async () => {
  const fs = createMemoryFuseFileSystem(), foreign = createMemoryFuseFileSystem();
  let acquired = 0;
  const source = { [Symbol.asyncIterator]() { acquired++; return toByteSource("x")[Symbol.asyncIterator](); } };
  try {
    const first = { ...file(fs, "a"), source };
    for (const invalid of [
      first,
      { ...file(fs, "b"), name: bytes("../b") },
      { ...file(fs, "b"), parent: foreign.root },
      { ...file(fs, "b"), mode: -1 },
      { ...file(fs, "b"), maxBytes: -1 },
      { ...file(fs, "b"), atimeNs: 1 },
      { ...file(fs, "b"), mtimeNs: "2" },
      { ...file(fs, "b"), expected: undefined },
      { ...file(fs, "b"), expected: {} },
      { ...file(fs, "b"), source: {} },
      { ...file(fs, "b"), preserveIdentity: true },
      { ...file(fs, "b"), ownCleanup: true },
    ]) {
      await assert.rejects(fs.publishBatch!([first, invalid as FuseBatchFile]));
      assert.equal(acquired, 0);
      await assert.rejects(fs.lookup(fs.root, bytes("a")), { code: "ENOENT" });
    }
    await assert.rejects(fs.publishBatch!([first], { remove: [] } as never));
    assert.equal(acquired, 0);
  } finally { await fs.destroy(); await foreign.destroy(); }
});

test("malformed sparse batches do not leak staging metadata", async () => {
  const fs = createMemoryFuseFileSystem({ maxMetadataUnits: 4 });
  try {
    const sparse: FuseBatchFile[] = [file(fs, "a", "")];
    sparse.length = 2;
    await assert.rejects(fs.publishBatch!(sparse));
    const [entry] = await fs.publishBatch!([file(fs, "a", "")]);
    await fs.forget(entry!.ino, 1);
  } finally { await fs.destroy(); }
});

test("batch enforces source backpressure, snapshots names and closes the failing iterator exactly once", async () => {
  const fs = createMemoryFuseFileSystem();
  const name = bytes("a"), guardName = bytes("guard");
  const failure = new Error("source acquisition failed");
  const calls: string[] = [];
  let next = 0;
  const source = { [Symbol.asyncIterator]() {
    calls.push("acquire a");
    return {
      async next() {
        calls.push(`next a ${next}`);
        if (next++ === 0) return { done: false as const, value: bytes("a") };
        return { done: true as const, value: undefined };
      },
      async return() { calls.push("close a"); return { done: true as const, value: undefined }; },
    };
  } };
  try {
    const outputs = await fs.publishBatch!([{ ...file(fs, "a"), name, source }, {
      ...file(fs, "b"), source: (async function* () {
        calls.push("acquire b"); name[0] = 120; guardName[0] = 120;
        yield bytes("b");
      })(),
    }], { entries: [{ parent: fs.root, name: guardName, expected: null }] });
    assert.deepEqual(calls, ["acquire a", "next a 0", "next a 1", "acquire b"]);
    assert.deepEqual(await readFuseFile(fs, "/a"), bytes("a"));
    for (const entry of outputs) await fs.forget(entry.ino, 1);
    await assert.rejects(fs.publishBatch!([file(fs, "c"), {
      ...file(fs, "d"), source: { [Symbol.asyncIterator]() { throw failure; } },
    }]), error => error === failure);
    await assert.rejects(fs.lookup(fs.root, bytes("c")), { code: "ENOENT" });
    let closed = 0;
    await assert.rejects(fs.publishBatch!([file(fs, "c"), {
      ...file(fs, "d"), maxBytes: 1, source: { [Symbol.asyncIterator]() { return {
        async next() { return { done: false as const, value: bytes("too long") }; },
        async return() { closed++; throw failure; },
      }; } },
    }]), { code: "EFBIG" });
    assert.equal(closed, 1);
    await assert.rejects(fs.lookup(fs.root, bytes("c")), { code: "ENOENT" });
  } finally { await fs.destroy(); }
});

test("batch logical quota credits only fully replaced unretained inodes", async () => {
  const fs = createMemoryFuseFileSystem({ maxBytes: 4 });
  try {
    await writeFuseFile(fs, "/a", bytes("aa"));
    await writeFuseFile(fs, "/b", bytes("bb"));
    const a = await fs.lookup(fs.root, bytes("a")), b = await fs.lookup(fs.root, bytes("b"));
    const files = [{ ...file(fs, "a", "AA"), expected: a.attr.revision! }, { ...file(fs, "b", "BB"), expected: b.attr.revision! }];
    const handle = await fs.open(a.ino);
    await fs.forget(a.ino, 1); await fs.forget(b.ino, 1);
    await assert.rejects(fs.publishBatch!(files), { code: "ENOSPC" });
    assert.deepEqual(await readFuseFile(fs, "/b"), bytes("bb"));
    await fs.release(a.ino, handle);
    const outputs = await fs.publishBatch!(files);
    assert.deepEqual(await readFuseFile(fs, "/a"), bytes("AA"));
    assert.deepEqual(await readFuseFile(fs, "/b"), bytes("BB"));
    for (const entry of outputs) await fs.forget(entry.ino, 1);
  } finally { await fs.destroy(); }
});

test.each(["absence", "replacement", "ancestor"] as const)("overlay batch rechecks lower %s before upper commit", async change => {
  const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  if (change === "replacement") await writeFuseFile(lower, "/a", bytes("old"));
  if (change === "ancestor") {
    await lower.mkdir!(lower.root, bytes("dir"), 0o755);
    await upper.mkdir!(upper.root, bytes("dir"), 0o755);
  }
  const fs = createOverlayFuseFileSystem({ upper, lower });
  try {
    const original = change === "replacement" ? await fs.lookup(fs.root, bytes("a")) : undefined;
    const directory = change === "ancestor" ? await fs.lookup(fs.root, bytes("dir")) : undefined;
    await assert.rejects(fs.publishBatch!([
      { ...file(fs, "a"), expected: original?.attr.revision ?? null },
      { ...file(fs, "b"), source: (async function* () {
        yield bytes("b");
        if (change === "ancestor") await lower.rename!(lower.root, bytes("dir"), lower.root, bytes("moved"));
        else await writeFuseFile(lower, "/a", bytes("raced"));
      })() },
    ], directory ? { ancestors: [{ parent: fs.root, name: bytes("dir"), ino: directory.ino }] } : {}), { code: "EAGAIN" });
    await assert.rejects(upper.lookup(upper.root, bytes("a")), { code: "ENOENT" });
    await assert.rejects(upper.lookup(upper.root, bytes("b")), { code: "ENOENT" });
  } finally { await fs.destroy(); await upper.destroy(); await lower.destroy(); }
});

test("an unsupported overlay lower guard refuses before acquiring any source", async () => {
  const upper = createMemoryFuseFileSystem(), memory = createMemoryFuseFileSystem();
  const lower = { ...memory }, fs = createOverlayFuseFileSystem({ upper, lower });
  let acquired = 0;
  try {
    await assert.rejects(fs.publishBatch!([{ ...file(fs, "a"), source: { [Symbol.asyncIterator]() {
      acquired++; return toByteSource("a")[Symbol.asyncIterator]();
    } } }]), { code: "ENOTSUP" });
    assert.equal(acquired, 0);
  } finally { await fs.destroy(); await upper.destroy(); await memory.destroy(); }
});

test.each(["target", "ancestor", "entry"] as const)("batch revalidates %s guards after all sources", async guard => {
  const fs = createMemoryFuseFileSystem();
  try {
    const directory = await fs.mkdir!(fs.root, bytes("dir"), 0o755);
    await writeFuseFile(fs, "/dir/a", bytes("old"));
    await writeFuseFile(fs, "/input", bytes("input"));
    const old = await fs.lookup(directory.ino, bytes("a")), input = await fs.lookup(fs.root, bytes("input"));
    const source = (async function* () {
      yield bytes("staged");
      if (guard === "target") await writeFuseFile(fs, "/dir/a", bytes("raced"));
      else if (guard === "ancestor") await fs.rename!(fs.root, bytes("dir"), fs.root, bytes("moved"));
      else await writeFuseFile(fs, "/input", bytes("raced"));
    })();
    await assert.rejects(fs.publishBatch!([
      { ...file(fs, "a", "new"), parent: directory.ino, expected: old.attr.revision! },
      { ...file(fs, "b"), source },
    ], {
      ancestors: [{ parent: fs.root, name: bytes("dir"), ino: directory.ino }],
      entries: [{ parent: fs.root, name: bytes("input"), expected: input.attr.revision! }],
    }), { code: "EAGAIN" });
    assert.deepEqual(await readFuseFile(fs, guard === "ancestor" ? "/moved/a" : "/dir/a"), bytes(guard === "target" ? "raced" : "old"));
    await assert.rejects(fs.lookup(fs.root, bytes("b")), { code: "ENOENT" });
  } finally { await fs.destroy(); }
});

test.each([{ maxBytes: 3 }, { maxRetainedBytes: 3 }, { maxMetadataUnits: 5 }, { maxFileBytes: 1 }])(
  "batch quota failure refunds staging and leaves no output: %j", async limits => {
    const fs = createMemoryFuseFileSystem(limits);
    try {
      await assert.rejects(fs.publishBatch!([file(fs, "a", "aa"), file(fs, "b", "bb")]));
      await assert.rejects(fs.lookup(fs.root, bytes("a")), { code: "ENOENT" });
      await assert.rejects(fs.lookup(fs.root, bytes("b")), { code: "ENOENT" });
      const [entry] = await fs.publishBatch!([file(fs, "a", "x")]);
      await fs.forget(entry!.ino, 1);
    } finally { await fs.destroy(); }
  },
);

test.each([false, 0, "", null])("batch preserves cancellation reason %j and closes only the acquired producer", async reason => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  let closes = 0, later = 0;
  const source = { [Symbol.asyncIterator]() { return {
    next() { started(); return new Promise<IteratorResult<Uint8Array>>(() => {}); },
    async return() { closes++; return { done: true as const, value: undefined }; },
  }; } };
  const pending = fs.publishBatch!([file(fs, "a"), { ...file(fs, "b"), source }, {
    ...file(fs, "c"), source: { [Symbol.asyncIterator]() { later++; return toByteSource("c")[Symbol.asyncIterator](); } },
  }], { signal: controller.signal });
  const rejected = assert.rejects(pending, error => error === reason);
  await ready;
  controller.abort(reason);
  await rejected;
  assert.equal(closes, 1); assert.equal(later, 0);
  await assert.rejects(fs.lookup(fs.root, bytes("a")), { code: "ENOENT" });
  await fs.destroy();
});

test("batch refuses cross-provider mounts, read-only and quota routes before pulling sources", async () => {
  const left = createMemoryFuseFileSystem(), right = createMemoryFuseFileSystem();
  const mount = createMountFuseFileSystem([{ path: "/", core: left, readOnly: false }, { path: "/other", core: right, readOnly: false }]);
  const readonly = createReadOnlyFuseFileSystem(left), quota = createQuotaFuseFileSystem(left, { maxBytes: 1 });
  let acquired = 0;
  const source = { [Symbol.asyncIterator]() { acquired++; return toByteSource("x")[Symbol.asyncIterator](); } };
  try {
    const other = await mount.lookup(mount.root, bytes("other"));
    await assert.rejects(mount.publishBatch!([{ ...file(mount, "a"), source }, { ...file(mount, "b"), parent: other.ino, source }]), { code: "ENOTSUP" });
    await assert.rejects(readonly.publishBatch!([{ ...file(readonly, "a"), source }]), { code: "EROFS" });
    assert.equal(quota.publishBatch, undefined);
    assert.equal(acquired, 0);
    await assert.rejects(left.lookup(left.root, bytes("a")), { code: "ENOENT" });
    await assert.rejects(right.lookup(right.root, bytes("b")), { code: "ENOENT" });
  } finally { await mount.destroy(); await readonly.destroy(); await quota.destroy(); await left.destroy(); await right.destroy(); }
});

test("overlay batch refuses lower-only parents without preliminary copy-up", async () => {
  const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  await lower.mkdir!(lower.root, bytes("dir"), 0o755);
  const fs = createOverlayFuseFileSystem({ upper, lower });
  let acquired = 0;
  const source = { [Symbol.asyncIterator]() { acquired++; return toByteSource("x")[Symbol.asyncIterator](); } };
  try {
    const directory = await fs.lookup(fs.root, bytes("dir"));
    await assert.rejects(fs.publishBatch!([{ ...file(fs, "a"), source }, { ...file(fs, "b"), parent: directory.ino, source }]), { code: "ENOTSUP" });
    assert.equal(acquired, 0);
    await assert.rejects(upper.lookup(upper.root, bytes("dir")), { code: "ENOENT" });
    await assert.rejects(upper.lookup(upper.root, bytes("a")), { code: "ENOENT" });
  } finally { await fs.destroy(); await upper.destroy(); await lower.destroy(); }
});

test("scoped batch applies creation masks, rejects foreign bindings and revalidates writable-root ancestry", async () => {
  const memory = createMemoryFuseFileSystem();
  const directory = await memory.mkdir!(memory.root, bytes("dir"), 0o755);
  const outside = await memory.mkdir!(memory.root, bytes("outside"), 0o755);
  const fs = scopeFuseFileSystem(memory, () => {}, new AbortController().signal, {
    creationMask: 0o027,
    writableRoots: [{ ino: directory.ino, ancestors: [{ parent: memory.root, name: bytes("dir"), ino: directory.ino }] }],
  });
  let acquired = 0;
  const source = { [Symbol.asyncIterator]() { acquired++; return toByteSource("x")[Symbol.asyncIterator](); } };
  try {
    const outputs = await fs.publishBatch!([
      { ...file(fs, "a"), parent: directory.ino },
      { ...file(fs, "b"), parent: directory.ino, mode: 0o666 },
    ]);
    assert.equal(outputs[0]!.attr.mode! & 0o777, 0o640);
    assert.equal(outputs[1]!.attr.mode! & 0o777, 0o666);
    await assert.rejects(fs.publishBatch!([{ ...file(fs, "c"), parent: directory.ino, source }], {
      entries: [{ parent: outside.ino, name: bytes("guard"), expected: null }],
    }), { code: "EBADF" });
    await assert.rejects(fs.publishBatch!([{ ...file(fs, "c"), parent: fs.root, source }]), { code: "EACCES" });
    assert.equal(acquired, 0);
    await assert.rejects(fs.publishBatch!([{ ...file(fs, "c"), parent: directory.ino, source: (async function* () {
      yield bytes("x");
      await memory.rename!(memory.root, bytes("dir"), memory.root, bytes("moved"));
    })() }]), { code: "EAGAIN" });
    await assert.rejects(memory.lookup(directory.ino, bytes("c")), { code: "ENOENT" });
  } finally { await fs.destroy(); await memory.destroy(); }
});

test("null-only devices refuse a mixed batch before pulling and retain the lower directory", async () => {
  const memory = createMemoryFuseFileSystem();
  const directory = await memory.mkdir!(memory.root, bytes("dev"), 0o755);
  await memory.forget(directory.ino, 1);
  await writeFuseFile(memory, "/dev/null", bytes("backing"));
  const fs = createDeviceFuseFileSystem(memory, undefined, "null");
  const retained = await fs.lookup(fs.root, bytes("dev"));
  let acquired = 0;
  const source = { [Symbol.asyncIterator]() { acquired++; return toByteSource("x")[Symbol.asyncIterator](); } };
  try {
    await assert.rejects(fs.publishBatch!([
      { ...file(fs, "ordinary"), parent: retained.ino, source },
      { ...file(fs, "null"), parent: retained.ino, source },
    ]), { code: "EBUSY" });
    assert.equal(acquired, 0);
    await assert.rejects(readFuseFile(memory, "/dev/ordinary"), { code: "ENOENT" });
    await memory.rename!(memory.root, bytes("dev"), memory.root, bytes("moved"));
    const replacement = await memory.mkdir!(memory.root, bytes("dev"), 0o755);
    await memory.forget(replacement.ino, 1);
    const output = await fs.publishBatch!([{ ...file(fs, "ordinary"), parent: retained.ino }]);
    for (const entry of output) await fs.forget(entry.ino, 1);
    assert.deepEqual(await readFuseFile(memory, "/moved/ordinary"), bytes("ordinary"));
    assert.deepEqual(await readFuseFile(memory, "/moved/null"), bytes("backing"));
    await assert.rejects(readFuseFile(memory, "/dev/ordinary"), { code: "ENOENT" });
  } finally { await fs.forget(retained.ino, 1); await fs.destroy(); await memory.destroy(); }
});
