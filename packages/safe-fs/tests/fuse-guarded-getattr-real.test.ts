import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { openRealFuseFileSystem } from "../src/fs/real/fuse.js";
import { loadNativeSeekBinding } from "../src/node/native-seek.js";
import type { FuseRevision } from "../src/contracts/fuse.js";
import { nativeRealBinding, nativeRealStat } from "./helpers/native-real-binding.js";

vi.mock("../src/node/native-seek.js", () => ({ loadNativeSeekBinding: vi.fn() }));

test("real guarded metadata observes the retained handle descriptor after lookup retirement", async () => {
  const binding = nativeRealBinding();
  let stat = nativeRealStat({ ino: 2n, mode: 0o100600, size: 6n });
  binding.realLookup.mockResolvedValue({ errno: 0, fd: 11, stat });
  binding.realOpen.mockResolvedValue({ errno: 0, fd: 12, stat });
  binding.realGetattr.mockImplementation(async fd => ({ errno: 0, stat: fd === 12 ? stat : nativeRealStat() }));
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/machine");
  try {
    const file = await fs.lookup(fs.root, new TextEncoder().encode("file"));
    const fh = await fs.open(file.ino);
    const before = await fs.getattr(file.ino, fh);
    assert.ok(before.revision);
    await fs.forget(file.ino, 1);
    assert.equal((await fs.getattr(file.ino, fh, { expected: before.revision })).size, 6n);
    stat = { ...stat, ctimeNsec: 1 };
    await assert.rejects(fs.getattr(file.ino, fh, { expected: before.revision }), { code: "EAGAIN" });
    await assert.rejects(fs.getattr(file.ino, fh, { expected: {} as FuseRevision }), { code: "EAGAIN" });
    assert.equal(binding.realLookup.mock.calls.length, 1);
    assert.ok(binding.realGetattr.mock.calls.every(([fd]) => fd === 12));
    await fs.release(file.ino, fh);
    await assert.rejects(fs.getattr(file.ino, fh, { expected: before.revision }), { code: "EBADF" });
  } finally { await fs.destroy(); }
});

test("real guarded metadata preserves native errors and cancellation over stale validation", async () => {
  const binding = nativeRealBinding();
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/machine");
  try {
    const expected = {} as FuseRevision;
    binding.realGetattr.mockResolvedValue({ errno: 5 });
    await assert.rejects(fs.getattr(fs.root, undefined, { expected }), { code: "EIO" });
    const controller = new AbortController();
    binding.realGetattr.mockImplementation(async () => {
      controller.abort(false);
      return { errno: 0, stat: nativeRealStat({ ctimeNsec: 1 }) };
    });
    await assert.rejects(fs.getattr(fs.root, undefined, { expected, signal: controller.signal }), error => error === false);
  } finally { await fs.destroy(); }
});
