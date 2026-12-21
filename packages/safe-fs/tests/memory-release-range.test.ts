import assert from "node:assert/strict";
import { onTestFinished, test, vi } from "vitest";
import { MemoryAllocation } from "../src/fs/memory/ledger.js";
import { openFuseFile } from "../src/fs/fuse-runtime.js";
import { removeFusePath } from "../src/fs/fuse-path-mutations.js";
import { createTrackedMemoryFuseFileSystem, memoryUsage } from "./helpers/memory-ledger.js";

function observeScrubbing() {
  const cleared: { capacity: number; end: number; data: Uint8Array }[] = [];
  const release = MemoryAllocation.prototype.release;
  const spy = vi.spyOn(MemoryAllocation.prototype, "release").mockImplementation(function(this: MemoryAllocation) {
    const fill = vi.spyOn(this.data, "fill");
    try {
      return release.call(this);
    } finally {
      for (const [, , end] of fill.mock.calls) {
        cleared.push({ capacity: this.data.byteLength, end: end ?? this.data.byteLength, data: this.data });
      }
      fill.mockRestore();
    }
  });
  onTestFinished(() => spy.mockRestore());
  return cleared;
}

test("release clears only the used prefix of spare capacity and returns the full reservation", async () => {
  const fs = createTrackedMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const initial = memoryUsage(fs);
  const cleared = observeScrubbing();
  const file = await openFuseFile(fs, "/f", { flag: "w", access: "readwrite" });
  await fs.write!(file.ino, file.fh, 0n, Uint8Array.of(91));
  assert.equal(memoryUsage(fs)[0] - initial[0], 66);
  await file.release();
  await removeFusePath(fs, "/f");
  assert.deepEqual(cleared.map(({ capacity, end }) => [capacity, end]), [[64, 1]]);
  assert.ok(cleared[0]!.data.every(byte => byte === 0));
  assert.deepEqual(memoryUsage(fs), initial);
});

test("append, sparse writes, shrink and regrowth retain the greatest used end", async () => {
  const fs = createTrackedMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const cleared = observeScrubbing();
  const file = await openFuseFile(fs, "/f", { flag: "w", access: "readwrite" });
  await fs.write!(file.ino, file.fh, 0n, new Uint8Array(40).fill(91));
  await fs.append!(file.ino, file.fh, Uint8Array.of(92));
  await fs.write!(file.ino, file.fh, 49n, Uint8Array.of(93));
  assert.deepEqual(await fs.read(file.ino, file.fh, 40n, 10), Uint8Array.of(92, 0, 0, 0, 0, 0, 0, 0, 0, 93));
  await fs.setattr!(file.ino, { size: 32n }, file.fh);
  await fs.setattr!(file.ino, { size: 48n }, file.fh);
  assert.deepEqual(await fs.read(file.ino, file.fh, 32n, 16), new Uint8Array(16));
  await file.release();
  await removeFusePath(fs, "/f");
  assert.deepEqual(cleared.map(({ capacity, end }) => [capacity, end]), [[64, 50]]);
  assert.ok(cleared[0]!.data.every(byte => byte === 0));
});

test("growth copies and retained snapshots scrub independently on their final release", async () => {
  const fs = createTrackedMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const cleared = observeScrubbing();
  const file = await openFuseFile(fs, "/f", { flag: "w", access: "readwrite" });
  await fs.write!(file.ino, file.fh, 0n, new Uint8Array(40).fill(91));
  await fs.setattr!(file.ino, { size: 65n }, file.fh);
  assert.deepEqual(cleared.map(({ capacity, end }) => [capacity, end]), [[64, 40]]);
  const snapshot = await fs.openSnapshot!(file.ino);
  await fs.write!(file.ino, file.fh, 64n, Uint8Array.of(92));
  assert.equal(cleared.length, 1);
  assert.deepEqual(await fs.read(file.ino, snapshot, 40n, 25), new Uint8Array(25));
  await fs.release(file.ino, snapshot);
  await file.release();
  await removeFusePath(fs, "/f");
  assert.deepEqual(cleared.map(({ capacity, end }) => [capacity, end]), [[64, 40], [80, 65], [65, 65]]);
  for (const { data } of cleared) assert.ok(data.every(byte => byte === 0));
});

for (const position of [40n, 70n]) {
  test(`partially failed write at ${position} is included in cleanup without changing logical accounting`, async () => {
    const fs = createTrackedMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const cleared = observeScrubbing();
    const file = await openFuseFile(fs, "/f", { flag: "w", access: "readwrite" });
    await fs.write!(file.ino, file.fh, 0n, new Uint8Array(32).fill(91));
    const usage = memoryUsage(fs);
    const before = await fs.getattr(file.ino, file.fh);
    const source = Uint8Array.of(92, 93);
    const failure = new Error("partial copy failure");
    const set = Uint8Array.prototype.set;
    const injected = vi.spyOn(Uint8Array.prototype, "set").mockImplementation(function(this: Uint8Array, bytes, offset = 0) {
      set.call(this, bytes, offset);
      if (bytes === source) throw failure;
    });
    try {
      await assert.rejects(fs.write!(file.ino, file.fh, position, source), error => error === failure);
    } finally { injected.mockRestore(); }
    assert.deepEqual(await fs.getattr(file.ino, file.fh), before);
    assert.deepEqual(memoryUsage(fs), usage);
    assert.deepEqual(await fs.read(file.ino, file.fh, 0n, 100), new Uint8Array(32).fill(91));
    await file.release();
    await removeFusePath(fs, "/f");
    assert.deepEqual(cleared.map(({ capacity, end }) => [capacity, end]),
      position === 40n ? [[64, 42]] : [[72, 72], [64, 32]]);
    for (const { data } of cleared) assert.ok(data.every(byte => byte === 0));
  });
}
