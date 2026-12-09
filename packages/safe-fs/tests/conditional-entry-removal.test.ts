import assert from "node:assert/strict";
import { onTestFinished, test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import type { FuseFileSystem, FuseRevision } from "../src/contracts/fuse.js";
import { FsError } from "../src/contracts/errors.js";
import { mkdirFusePath, linkFusePath, renameFusePath, removeFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { resolveFusePath, readFuseFile, writeFuseFile, statFusePath } from "../src/fs/fuse-runtime.js";
const bytes = (text: string) => new TextEncoder().encode(text);

async function fixture(view: "memory" | "scope" | "mount" | "devices" = "memory", configure?: (memory: FuseFileSystem) => void, signal = new AbortController().signal) {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/work");
  configure?.(memory);
  const fs = view === "scope" ? scopeFuseFileSystem(memory, () => {}, signal)
    : view === "mount" ? createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }])
    : view === "devices" ? createDeviceFuseFileSystem(memory) : memory;
  const parent = await resolveFusePath(fs, "/work");
  onTestFinished(async () => { await parent.forget(); if (fs !== memory) await fs.destroy(); await memory.destroy(); });
  return { memory, fs, parent };
}

for (const view of ["memory", "scope", "mount", "devices"] as const) {
  for (const type of ["file", "symlink", "directory"] as const) {
    test(`${view} conditionally removes exact ${type} without following final links`, async () => {
      const { fs, parent } = await fixture(view);
      await writeFuseFile(fs, "/target", Uint8Array.of(9));
      if (type === "file") await writeFuseFile(fs, "/work/entry", Uint8Array.of(1));
      else if (type === "directory") await mkdirFusePath(fs, "/work/entry");
      else await symlinkFusePath(fs, "/target", "/work/entry");
      const expected = await statFusePath(fs, "/work/entry", { followFinal: false });
      const options = { expected: expected.revision!, ancestors: parent.ancestors };
      if (type === "directory") await fs.rmdir!(parent.ino, bytes("entry"), options);
      else await fs.unlink!(parent.ino, bytes("entry"), options);
      await assert.rejects(statFusePath(fs, "/work/entry", { followFinal: false }), { code: "ENOENT" });
      assert.deepEqual(await readFuseFile(fs, "/target"), Uint8Array.of(9));
    });
    test(`${view} refuses replaced ${type} and parent`, async () => {
      const { fs, parent } = await fixture(view);
      if (type === "file") await writeFuseFile(fs, "/work/entry", Uint8Array.of(1));
      else if (type === "directory") await mkdirFusePath(fs, "/work/entry");
      else await symlinkFusePath(fs, "/target", "/work/entry");
      const expected = await statFusePath(fs, "/work/entry", { followFinal: false });
      await renameFusePath(fs, "/work/entry", "/work/held");
      await writeFuseFile(fs, "/work/entry", Uint8Array.of(9));
      const options = { expected: expected.revision!, ancestors: parent.ancestors };
      await assert.rejects(fs.unlink!(parent.ino, bytes("entry"), options), { code: "EAGAIN" });
      await renameFusePath(fs, "/work", "/held");
      await mkdirFusePath(fs, "/work");
      await writeFuseFile(fs, "/work/entry", Uint8Array.of(7));
      await assert.rejects(fs.unlink!(parent.ino, bytes("entry"), options), { code: "EAGAIN" });
      assert.deepEqual(await readFuseFile(fs, "/work/entry"), Uint8Array.of(7));
    });
  }
  test(`${view} returns inode and parent snapshots produced by its own unlink`, async () => {
    const { fs, parent } = await fixture(view);
    await writeFuseFile(fs, "/work/entry", Uint8Array.of(4));
    await linkFusePath(fs, "/work/entry", "/work/peer");
    const expected = await statFusePath(fs, "/work/entry");
    const receipt = await fs.unlink!(parent.ino, bytes("entry"), { expected: expected.revision!, returnReceipt: true });
    assert.ok(receipt);
    assert.equal(receipt.entry.nlink, 1n);
    assert.equal(receipt.entry.ino, expected.ino);
    assert.notEqual(receipt.entry.revision, expected.revision);
    assert.equal(receipt.entry.revision, (await statFusePath(fs, "/work/peer")).revision);
    assert.equal(receipt.parent.type, "directory");
    const final = await fs.unlink!(parent.ino, bytes("peer"), { expected: receipt.entry.revision!, returnReceipt: true });
    assert.ok(final);
    assert.equal(final.entry.nlink, 0n);
    assert.equal(final.entry.size, 1n);
    await assert.rejects(statFusePath(fs, "/work/peer"), { code: "ENOENT" });
  });
  test(`${view} removal receipt cannot authorize a later same-tick same-size write`, async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1234);
    try {
      const { fs, parent } = await fixture(view);
      await writeFuseFile(fs, "/work/entry", Uint8Array.of(4));
      await linkFusePath(fs, "/work/entry", "/work/peer");
      const expected = await statFusePath(fs, "/work/entry");
      const receipt = await fs.unlink!(parent.ino, bytes("entry"), { expected: expected.revision!, returnReceipt: true });
      assert.ok(receipt);
      await writeFuseFile(fs, "/work/peer", Uint8Array.of(9));
      await assert.rejects(fs.unlink!(parent.ino, bytes("peer"), { expected: receipt.entry.revision! }), { code: "EAGAIN" });
      assert.deepEqual(await readFuseFile(fs, "/work/peer"), Uint8Array.of(9));
    } finally { clock.mockRestore(); }
  });
  test(`${view} refuses nonempty directories without deleting children`, async () => {
    const { fs, parent } = await fixture(view);
    await mkdirFusePath(fs, "/work/entry");
    await writeFuseFile(fs, "/work/entry/child", Uint8Array.of(3));
    const expected = await statFusePath(fs, "/work/entry");
    await assert.rejects(fs.rmdir!(parent.ino, bytes("entry"), { expected: expected.revision! }), { code: "ENOTEMPTY" });
    assert.deepEqual(await readFuseFile(fs, "/work/entry/child"), Uint8Array.of(3));
  });
  test(`${view} refuses stale revisions and precommit cancellation`, async () => {
    const { fs, parent } = await fixture(view);
    await writeFuseFile(fs, "/work/entry", Uint8Array.of(1));
    const expected = await statFusePath(fs, "/work/entry");
    await writeFuseFile(fs, "/work/entry", Uint8Array.of(2));
    await assert.rejects(fs.unlink!(parent.ino, bytes("entry"), { expected: expected.revision! }), { code: "EAGAIN" });
    const controller = new AbortController(); controller.abort(false);
    await assert.rejects(fs.unlink!(parent.ino, bytes("entry"), { signal: controller.signal }), error => error === false);
    assert.deepEqual(await readFuseFile(fs, "/work/entry"), Uint8Array.of(2));
  });
}

test("conditional entry removal refuses foreign revision authority", async () => {
  const { fs, parent } = await fixture();
  await writeFuseFile(fs, "/work/entry", Uint8Array.of(1));
  await assert.rejects(fs.unlink!(parent.ino, bytes("entry"), { expected: {} as FuseRevision }), { code: "EAGAIN" });
  assert.deepEqual(await readFuseFile(fs, "/work/entry"), Uint8Array.of(1));
});

test("scoped removal respects operation budget and revoked lifetime", async () => {
  const { memory } = await fixture();
  await writeFuseFile(memory, "/entry", Uint8Array.of(1));
  const budget = new Error("budget exhausted");
  const limited = scopeFuseFileSystem(memory, () => { throw budget; }, new AbortController().signal);
  const controller = new AbortController(), scoped = scopeFuseFileSystem(memory, () => {}, controller.signal);
  try {
    await assert.rejects(limited.unlink!(limited.root, bytes("entry")), error => error === budget);
    controller.abort(false);
    await assert.rejects(scoped.unlink!(scoped.root, bytes("entry")), error => error === false);
    assert.deepEqual(await readFuseFile(memory, "/entry"), Uint8Array.of(1));
  } finally { await limited.destroy(); await scoped.destroy(); }
});

test("entry removal preserves hardlinks and refuses root or terminal dots", async () => {
  const { fs, parent } = await fixture();
  await writeFuseFile(fs, "/work/entry", Uint8Array.of(4));
  await linkFusePath(fs, "/work/entry", "/work/alias");
  await fs.unlink!(parent.ino, bytes("entry"), { expected: (await statFusePath(fs, "/work/entry")).revision! });
  assert.deepEqual(await readFuseFile(fs, "/work/alias"), Uint8Array.of(4));
  assert.equal((await statFusePath(fs, "/work/alias")).nlink, 1n);
  await assert.rejects(removeFusePath(fs, "/work/."), { code: "EINVAL" });
  await assert.rejects(removeFusePath(fs, "/"), { code: "EBUSY" });
});

test("read-only removal refuses and quota removal reclaims admitted storage", async () => {
  const { memory } = await fixture();
  await writeFuseFile(memory, "/entry", Uint8Array.of(1));
  const readonly = createReadOnlyFuseFileSystem(memory), quota = createQuotaFuseFileSystem(memory, { maxBytes: 1 });
  try {
    const expected = await statFusePath(quota, "/entry");
    await assert.rejects(readonly.unlink!(readonly.root, bytes("entry"), { expected: expected.revision! }), { code: "EROFS" });
    await quota.unlink!(quota.root, bytes("entry"), { expected: expected.revision! });
    await writeFuseFile(quota, "/replacement", Uint8Array.of(2));
    assert.deepEqual(await readFuseFile(memory, "/replacement"), Uint8Array.of(2));
  } finally { await readonly.destroy(); await quota.destroy(); }
});

for (const view of ["scope", "mount", "devices"] as const) {
  test(`${view} preserves committed removal receipts after cancellation`, async () => {
    const controller = new AbortController();
    const { memory, fs, parent } = await fixture(view, memory => {
      const unlink = memory.unlink!;
      memory.unlink = async (...args) => { const receipt = await unlink(...args); controller.abort(false); return receipt; };
    }, controller.signal);
    await writeFuseFile(fs, "/work/entry", Uint8Array.of(1));
    await linkFusePath(fs, "/work/entry", "/work/peer");
    const expected = await statFusePath(fs, "/work/entry");
    const receipt = await fs.unlink!(parent.ino, bytes("entry"), { expected: expected.revision!, returnReceipt: true, signal: controller.signal });
    assert.ok(receipt);
    assert.equal(receipt.entry.nlink, 1n);
    assert.equal(controller.signal.aborted, true);
    await assert.rejects(statFusePath(memory, "/work/entry"), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(memory, "/work/peer"), Uint8Array.of(1));
  });
  test(`${view} propagates unsupported receipts without falling back to ordinary removal`, async () => {
    let calls = 0;
    const { fs, parent } = await fixture(view, memory => {
      const unlink = memory.unlink!;
      memory.unlink = async (...args) => { calls++; if (args[2]?.returnReceipt) throw new FsError("ENOTSUP"); return unlink(...args); };
    });
    await writeFuseFile(fs, "/work/entry", Uint8Array.of(1));
    await assert.rejects(fs.unlink!(parent.ino, bytes("entry"), { returnReceipt: true }), { code: "ENOTSUP" });
    assert.equal(calls, 1);
    assert.deepEqual(await readFuseFile(fs, "/work/entry"), Uint8Array.of(1));
    await fs.unlink!(parent.ino, bytes("entry"));
    assert.equal(calls, 2);
  });
  for (const requested of [false, true]) test(`${view} forwards optional removal receipts=${requested}`, async () => {
    const { fs, parent } = await fixture(view);
    await writeFuseFile(fs, "/work/entry", Uint8Array.of(1));
    const receipt = await fs.unlink!(parent.ino, bytes("entry"), { returnReceipt: requested });
    if (requested) { assert.ok(receipt); assert.equal(receipt.entry.nlink, 0n); }
    else assert.equal(receipt, undefined);
  });
}

test("S3 namespace refuses receipt requests before mutation and retains ordinary removal", async () => {
  const { MockS3Client } = await import("../src/fs/s3/mock.js");
  const { createS3NamespaceFileSystem } = await import("../src/fs/s3/namespace.js");
  const client = new MockS3Client({ buckets: ["owned"] });
  const fs = await createS3NamespaceFileSystem({ client, bucket: "owned", key: "namespace.json" });
  await writeFuseFile(fs, "/entry", Uint8Array.of(1));
  const entry = await fs.lookup(fs.root, bytes("entry"));
  try {
    const writes = client.requests.filter(request => request.operation === "putObject").length;
    await assert.rejects(fs.unlink!(fs.root, bytes("entry"), { expected: entry.attr.revision!, returnReceipt: true }), { code: "ENOTSUP" });
    assert.equal(client.requests.filter(request => request.operation === "putObject").length, writes);
    assert.deepEqual(await readFuseFile(fs, "/entry"), Uint8Array.of(1));
    assert.equal(await fs.unlink!(fs.root, bytes("entry"), { expected: entry.attr.revision! }), undefined);
    await assert.rejects(fs.lookup(fs.root, bytes("entry")), { code: "ENOENT" });
  } finally { await fs.forget(entry.ino, 1); await fs.destroy(); }
});

test("scope captures receipt requests before charging the operation", async () => {
  const { memory } = await fixture();
  await writeFuseFile(memory, "/entry", Uint8Array.of(1));
  const options = { returnReceipt: true };
  const fs = scopeFuseFileSystem(memory, () => { options.returnReceipt = false; }, new AbortController().signal);
  try { const receipt = await fs.unlink!(fs.root, bytes("entry"), options); assert.ok(receipt); assert.equal(receipt.entry.nlink, 0n); }
  finally { await fs.destroy(); }
});

test("conditional removal observes scope cancellation inside an awaited backend", async () => {
  const controller = new AbortController();
  const { memory, fs, parent } = await fixture("scope", memory => {
    const unlink = memory.unlink!;
    memory.unlink = async (...args) => { await Promise.resolve(); controller.abort(false); return unlink(...args); };
  }, controller.signal);
  await writeFuseFile(fs, "/work/entry", Uint8Array.of(1));
  await assert.rejects(fs.unlink!(parent.ino, bytes("entry"), { expected: (await statFusePath(fs, "/work/entry")).revision! }), error => error === false);
  assert.deepEqual(await readFuseFile(memory, "/work/entry"), Uint8Array.of(1));
});

test("overlay conditionally removes lower entries while preserving the backing store", async () => {
  const { createOverlayFuseFileSystem } = await import("../src/fs/overlay/index.js");
  const { memory } = await fixture();
  await writeFuseFile(memory, "/entry", Uint8Array.of(1));
  const upper = createMemoryFuseFileSystem(), fs = createOverlayFuseFileSystem({ lower: memory, upper });
  try {
    const entry = await statFusePath(fs, "/entry");
    await fs.unlink!(fs.root, bytes("entry"), { expected: entry.revision! });
    await assert.rejects(statFusePath(fs, "/entry"), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(memory, "/entry"), Uint8Array.of(1));
  } finally { await fs.destroy(); await upper.destroy(); }
});
