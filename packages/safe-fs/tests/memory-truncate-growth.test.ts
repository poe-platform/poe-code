import assert from "node:assert/strict";
import { onTestFinished, test, vi } from "vitest";
import { openFuseFile } from "../src/fs/fuse-runtime.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";
import { createTrackedMemoryFuseFileSystem, memoryLedgers, memoryUsage } from "./helpers/memory-ledger.js";

test.each([{}, { maxFileBytes: 1024, maxRetainedBytes: 4096 }])(
  "incremental truncate growth amortizes allocation with limits %j", async options => {
    const fs = createTrackedMemoryFuseFileSystem(options);
    onTestFinished(() => fs.destroy());
    const handle = await openFuseFile(fs, "/f", { flag: "w", access: "readwrite" });
    onTestFinished(() => handle.release());
    const reserve = vi.spyOn(memoryLedgers.get(fs)!, "reserve");
    onTestFinished(() => reserve.mockRestore());
    for (let size = 1; size <= 1024; size++) {
      await fs.setattr!(handle.ino, { size: BigInt(size) }, handle.fh);
    }
    assert.equal((await fs.getattr(handle.ino, handle.fh)).size, 1024n);
    assert.deepEqual(await fs.read(handle.ino, handle.fh, 0n, 1024), new Uint8Array(1024));
    const allocated = reserve.mock.calls.reduce((sum, [bytes, units]) => sum + (units === 0 ? bytes : 0), 0);
    assert.ok(allocated <= 8 * 1024, `allocated ${allocated} bytes for a 1024-byte file`);
  }
);

test("truncate reuses spare capacity while preserving metadata and cancellation", async () => {
  const fs = createTrackedMemoryFuseFileSystem({ maxRetainedBytes: 66 });
  onTestFinished(() => fs.destroy());
  const handle = await openFuseFile(fs, "/f", { flag: "w", access: "readwrite" });
  onTestFinished(() => handle.release());
  await fs.write!(handle.ino, handle.fh, 0n, Uint8Array.of(7));
  const before = await fs.getattr(handle.ino, handle.fh);
  const usage = memoryUsage(fs);
  assert.equal(usage[0], 66);
  const reason = new Error("cancelled truncate");
  await assert.rejects(fs.setattr!(handle.ino, { size: 32n }, handle.fh, {
    signal: AbortSignal.abort(reason)
  }), error => error === reason);
  assert.deepEqual(await fs.getattr(handle.ino, handle.fh), before);
  assert.deepEqual(memoryUsage(fs), usage);
  const clock = vi.spyOn(Date, "now").mockReturnValue(Number(before.mtimeNs! / 1000000n) + 1000);
  onTestFinished(() => clock.mockRestore());
  const after = await fs.setattr!(handle.ino, { size: 32n }, handle.fh);
  assert.equal(after.size, 32n);
  assert.ok(after.mtimeNs! > before.mtimeNs!);
  assert.ok(after.ctimeNs! > before.ctimeNs!);
  assert.equal(after.atimeNs, before.atimeNs);
  assert.notEqual(after.revision, before.revision);
  assert.deepEqual(memoryUsage(fs), usage);
  assert.deepEqual(await fs.read(handle.ino, handle.fh, 0n, 32), Uint8Array.from({ length: 32 }, (_, i) => i === 0 ? 7 : 0));
});

test.each([8, 128])("truncate to %i bytes isolates snapshots and shrink/regrow never restores deleted bytes", async size => {
  const fs = createTrackedMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const handle = await openFuseFile(fs, "/f", { flag: "w", access: "readwrite" });
  onTestFinished(() => handle.release());
  const original = Uint8Array.of(1, 2, 3, 4);
  await fs.write!(handle.ino, handle.fh, 0n, original);
  const usage = memoryUsage(fs);
  const snapshot = await fs.openSnapshot!(handle.ino);
  const captured = await fs.getattr(handle.ino, snapshot);
  try {
    await fs.setattr!(handle.ino, { size: BigInt(size) }, handle.fh);
    assert.equal(memoryUsage(fs)[0], usage[0] + size);
    const grown = new Uint8Array(size);
    grown.set(original);
    assert.deepEqual(await fs.read(handle.ino, handle.fh, 0n, size), grown);
    await fs.write!(handle.ino, handle.fh, 0n, new Uint8Array(size).fill(9));
    assert.deepEqual(await fs.read(handle.ino, snapshot, 0n, size), original);
    assert.deepEqual(await fs.getattr(handle.ino, snapshot), captured);
    await fs.setattr!(handle.ino, { size: 2n }, handle.fh);
    for (let length = 3; length <= size; length++) {
      await fs.setattr!(handle.ino, { size: BigInt(length) }, handle.fh);
    }
    const regrown = new Uint8Array(size);
    regrown.set([9, 9]);
    assert.deepEqual(await fs.read(handle.ino, handle.fh, 0n, size), regrown);
    assert.deepEqual(await fs.read(handle.ino, snapshot, 0n, size), original);
  } finally {
    const retained = memoryUsage(fs)[0];
    await fs.release(handle.ino, snapshot);
    assert.equal(memoryUsage(fs)[0], retained - 64);
  }
});

test("truncate clamps growth to available overlap capacity and leaves failed growth unchanged", async () => {
  const fs = createTrackedMemoryFuseFileSystem({ maxFileBytes: 100, maxRetainedBytes: 136 });
  onTestFinished(() => fs.destroy());
  const handle = await openFuseFile(fs, "/f", { flag: "w", access: "readwrite" });
  onTestFinished(() => handle.release());
  await fs.setattr!(handle.ino, { size: 64n }, handle.fh);
  await fs.write!(handle.ino, handle.fh, 0n, Uint8Array.of(7));
  await fs.setattr!(handle.ino, { size: 65n }, handle.fh);
  assert.equal(memoryUsage(fs)[0], 72); // 64 old + 70 new + 2 name bytes fit during growth.
  await fs.setattr!(handle.ino, { size: 70n }, handle.fh);
  const before = await fs.getattr(handle.ino, handle.fh);
  const usage = memoryUsage(fs);
  for (const [size, code] of [[71n, "ENOSPC"], [101n, "EFBIG"]] as const) {
    await assert.rejects(fs.setattr!(handle.ino, { size }, handle.fh), { code });
    assert.deepEqual(await fs.getattr(handle.ino, handle.fh), before);
    assert.deepEqual(memoryUsage(fs), usage);
  }
  const expected = new Uint8Array(70);
  expected[0] = 7;
  assert.deepEqual(await fs.read(handle.ino, handle.fh, 0n, 100), expected);
});

test("truncate cannot mutate shared spare capacity when copying exceeds the retained limit", async () => {
  const fs = createTrackedMemoryFuseFileSystem({ maxRetainedBytes: 66 });
  onTestFinished(() => fs.destroy());
  const handle = await openFuseFile(fs, "/f", { flag: "w", access: "readwrite" });
  onTestFinished(() => handle.release());
  await fs.write!(handle.ino, handle.fh, 0n, Uint8Array.of(7));
  const snapshot = await fs.openSnapshot!(handle.ino);
  const before = await fs.getattr(handle.ino, handle.fh);
  const usage = memoryUsage(fs);
  await assert.rejects(fs.setattr!(handle.ino, { size: 2n }, handle.fh), { code: "ENOSPC" });
  assert.deepEqual(await fs.getattr(handle.ino, handle.fh), before);
  assert.deepEqual(memoryUsage(fs), usage);
  assert.deepEqual(await fs.read(handle.ino, snapshot, 0n, 2), Uint8Array.of(7));
  await fs.release(handle.ino, snapshot);
  await fs.setattr!(handle.ino, { size: 2n }, handle.fh);
  assert.deepEqual(await fs.read(handle.ino, handle.fh, 0n, 2), Uint8Array.of(7, 0));
});

test("Node bridge truncate accounts logical bytes across reuse, shrink and regrowth", async () => {
  const fs = createTrackedMemoryFuseFileSystem({ maxBytes: 4 });
  onTestFinished(() => fs.destroy());
  const bridge = createNodeFsBridge(fs);
  await bridge.writeFile("/f", Uint8Array.of(7));
  await bridge.writeFile("/g", Uint8Array.of(8));
  await bridge.truncate("/f", 3);
  await assert.rejects(bridge.truncate("/g", 2), { code: "ENOSPC" });
  await bridge.truncate("/f", 1);
  await bridge.truncate("/g", 3);
  assert.deepEqual(await bridge.readFile("/f"), Buffer.from([7]));
  assert.deepEqual(await bridge.readFile("/g"), Buffer.from([8, 0, 0]));
  await assert.rejects(bridge.truncate("/f", 2), { code: "ENOSPC" });
});
