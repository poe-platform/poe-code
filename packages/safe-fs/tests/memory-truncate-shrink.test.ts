import assert from "node:assert/strict";
import { onTestFinished, test, vi } from "vitest";
import { openFuseFile } from "../src/fs/fuse-runtime.js";
import { linkFusePath } from "../src/fs/fuse-path-mutations.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";
import { createTrackedMemoryFuseFileSystem, memoryLedgers, memoryUsage } from "./helpers/memory-ledger.js";

test.each([{}, { maxFileBytes: 16384, maxRetainedBytes: 65536 }])(
  "incremental shrinking amortizes allocations and releases large reductions with limits %j", async options => {
    const fs = createTrackedMemoryFuseFileSystem(options);
    onTestFinished(() => fs.destroy());
    const handle = await openFuseFile(fs, "/f", { flag: "w", access: "readwrite" });
    onTestFinished(() => handle.release());
    const original = Uint8Array.from({ length: 16384 }, (_, i) => i % 251 + 1);
    await fs.write!(handle.ino, handle.fh, 0n, original);
    const reserve = vi.spyOn(memoryLedgers.get(fs)!, "reserve");
    onTestFinished(() => reserve.mockRestore());
    for (let size = original.length - 1; size >= 64; size--) {
      await fs.setattr!(handle.ino, { size: BigInt(size) }, handle.fh);
    }
    const allocated = reserve.mock.calls.reduce((sum, [bytes, units]) => sum + (units === 0 ? bytes : 0), 0);
    assert.ok(allocated <= original.length * 4, `shrinking allocated ${allocated} replacement bytes`);
    assert.ok(memoryUsage(fs)[0] <= 64 * 4 + 2);
    assert.deepEqual(await fs.read(handle.ino, handle.fh, 0n, original.length), original.subarray(0, 64));
    await fs.setattr!(handle.ino, { size: BigInt(original.length) }, handle.fh);
    const expected = new Uint8Array(original.length);
    expected.set(original.subarray(0, 64));
    assert.deepEqual(await fs.read(handle.ino, handle.fh, 0n, original.length), expected);
    await fs.setattr!(handle.ino, { size: 0n }, handle.fh);
    assert.equal(memoryUsage(fs)[0], 2);
  }
);

test("small shrink at the retained limit preserves accounting, handles, metadata and zeroed regrowth", async () => {
  const fs = createTrackedMemoryFuseFileSystem({ maxRetainedBytes: 68 });
  onTestFinished(() => fs.destroy());
  const handle = await openFuseFile(fs, "/f", { flag: "w", access: "readwrite" });
  onTestFinished(() => handle.release());
  await fs.write!(handle.ino, handle.fh, 0n, new Uint8Array(64).fill(7));
  await linkFusePath(fs, "/f", "/g");
  const alias = await openFuseFile(fs, "/g", { flag: "r", access: "read" });
  onTestFinished(() => alias.release());
  const before = await fs.getattr(handle.ino, handle.fh);
  const usage = memoryUsage(fs);
  assert.equal(usage[0], 68);
  const reason = new Error("cancelled shrink");
  await assert.rejects(fs.setattr!(handle.ino, { size: 63n }, handle.fh, {
    signal: AbortSignal.abort(reason)
  }), error => error === reason);
  assert.deepEqual(await fs.getattr(handle.ino, handle.fh), before);
  const clock = vi.spyOn(Date, "now").mockReturnValue(Number(before.mtimeNs! / 1000000n) + 1000);
  onTestFinished(() => clock.mockRestore());
  const after = await fs.setattr!(handle.ino, { size: 63n }, handle.fh);
  assert.equal(after.size, 63n);
  assert.ok(after.mtimeNs! > before.mtimeNs!);
  assert.ok(after.ctimeNs! > before.ctimeNs!);
  assert.equal(after.atimeNs, before.atimeNs);
  assert.notEqual(after.revision, before.revision);
  assert.deepEqual(await fs.getattr(alias.ino, alias.fh), after);
  assert.deepEqual(memoryUsage(fs), usage);
  await assert.rejects(fs.create!(fs.root, new TextEncoder().encode("h"), {
    flag: "w", access: "readwrite"
  }), { code: "ENOSPC" });
  await fs.setattr!(handle.ino, { size: 64n }, handle.fh);
  const expected = new Uint8Array(64).fill(7);
  expected[63] = 0;
  assert.deepEqual(await fs.read(alias.ino, alias.fh, 0n, 64), expected);
});

test("alternating shrink and growth at a compaction boundary does not repeatedly copy the file", async () => {
  const fs = createTrackedMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const handle = await openFuseFile(fs, "/f", { flag: "w", access: "readwrite" });
  onTestFinished(() => handle.release());
  await fs.setattr!(handle.ino, { size: 4096n }, handle.fh);
  const reserve = vi.spyOn(memoryLedgers.get(fs)!, "reserve");
  onTestFinished(() => reserve.mockRestore());
  for (let i = 0; i < 64; i++) {
    await fs.setattr!(handle.ino, { size: 1024n }, handle.fh);
    await fs.setattr!(handle.ino, { size: 1025n }, handle.fh);
  }
  const allocated = reserve.mock.calls.reduce((sum, [bytes]) => sum + bytes, 0);
  assert.ok(allocated <= 4096 * 4, `alternating resize allocated ${allocated} bytes`);
});

test("Node bridge shrinking releases logical quota while retaining reusable capacity", async () => {
  const fs = createTrackedMemoryFuseFileSystem({ maxBytes: 65 });
  onTestFinished(() => fs.destroy());
  const bridge = createNodeFsBridge(fs);
  await bridge.writeFile("/f", new Uint8Array(64).fill(7));
  await bridge.writeFile("/g", Uint8Array.of(8));
  const usage = memoryUsage(fs);
  await bridge.truncate("/f", 63);
  assert.deepEqual(memoryUsage(fs), usage);
  await bridge.truncate("/g", 2);
  await assert.rejects(bridge.truncate("/f", 64), { code: "ENOSPC" });
  assert.deepEqual(await bridge.readFile("/f"), Buffer.alloc(63, 7));
  assert.deepEqual(await bridge.readFile("/g"), Buffer.from([8, 0]));
});

test("shrinking shared storage preserves snapshots and charges both allocations until release", async () => {
  const fs = createTrackedMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const handle = await openFuseFile(fs, "/f", { flag: "w", access: "readwrite" });
  onTestFinished(() => handle.release());
  const original = new Uint8Array(64).fill(7);
  await fs.write!(handle.ino, handle.fh, 0n, original);
  const snapshot = await fs.openSnapshot!(handle.ino);
  const captured = await fs.getattr(handle.ino, snapshot);
  try {
    await fs.setattr!(handle.ino, { size: 63n }, handle.fh);
    assert.equal(memoryUsage(fs)[0], 2 + 64 + 63);
    await fs.setattr!(handle.ino, { size: 62n }, handle.fh);
    assert.equal(memoryUsage(fs)[0], 2 + 64 + 63);
    await fs.setattr!(handle.ino, { size: 63n }, handle.fh);
    assert.deepEqual(await fs.read(handle.ino, handle.fh, 62n, 2), Uint8Array.of(0));
    assert.deepEqual(await fs.read(handle.ino, snapshot, 0n, 64), original);
    assert.deepEqual(await fs.getattr(handle.ino, snapshot), captured);
  } finally {
    await fs.release(handle.ino, snapshot);
  }
  assert.equal(memoryUsage(fs)[0], 2 + 63);
});

test.each([false, true])("failed shrink is atomic when replacement storage cannot fit (snapshot: %s)", async shared => {
  const fs = createTrackedMemoryFuseFileSystem({ maxRetainedBytes: 66 });
  onTestFinished(() => fs.destroy());
  const handle = await openFuseFile(fs, "/f", { flag: "w", access: "readwrite" });
  onTestFinished(() => handle.release());
  const original = new Uint8Array(64).fill(7);
  await fs.write!(handle.ino, handle.fh, 0n, original);
  const snapshot = shared ? await fs.openSnapshot!(handle.ino) : undefined;
  const before = await fs.getattr(handle.ino, handle.fh);
  const usage = memoryUsage(fs);
  try {
    await assert.rejects(fs.setattr!(handle.ino, { size: shared ? 63n : 8n }, handle.fh), { code: "ENOSPC" });
    assert.deepEqual(await fs.getattr(handle.ino, handle.fh), before);
    assert.deepEqual(await fs.read(handle.ino, handle.fh, 0n, 64), original);
    assert.deepEqual(memoryUsage(fs), usage);
    if (snapshot !== undefined) assert.deepEqual(await fs.read(handle.ino, snapshot, 0n, 64), original);
  } finally {
    if (snapshot !== undefined) await fs.release(handle.ino, snapshot);
  }
  await fs.setattr!(handle.ino, { size: 63n }, handle.fh);
  assert.deepEqual(memoryUsage(fs), [66, 4]);
});
