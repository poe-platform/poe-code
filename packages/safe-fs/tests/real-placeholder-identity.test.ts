import { expect, test, vi } from "vitest";
import { openRealFuseFileSystem } from "../src/fs/real/fuse.js";
import { loadNativeSeekBinding } from "../src/node/native-seek.js";
import { nativeRealBinding, nativeRealStat } from "./helpers/native-real-binding.js";
import type { NativeRealBinding } from "../src/native/loader.js";
vi.mock("../src/node/native-seek.js", () => ({ loadNativeSeekBinding: vi.fn() }));
const name = new TextEncoder().encode("file");

for (const phase of ["root", "lookup", "getattr"] as const) test(`native ${phase} refuses a placeholder inode without granting shared identity`, async () => {
  const binding = nativeRealBinding();
  const invalid = nativeRealStat({ dev: 0n, ino: 0n, mode: phase === "root" ? 0o040755 : 0o100640, size: 8n });
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  if (phase === "root") {
    binding.realRoot.mockResolvedValue({ errno: 0, fd: 10, stat: invalid });
    await expect(openRealFuseFileSystem("/machine")).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(binding.realClose).toHaveBeenCalledExactlyOnceWith(10);
    return;
  }
  const fs = await openRealFuseFileSystem("/machine");
  try {
    binding.realLookup.mockResolvedValue({ errno: 0, fd: 11, stat: phase === "lookup" ? invalid : nativeRealStat({ ino: 2n, mode: 0o100640, size: 8n }) });
    if (phase === "lookup") {
      await expect(fs.lookup(fs.root, name)).rejects.toMatchObject({ code: "ENOTSUP" });
      expect(binding.realClose).toHaveBeenCalledExactlyOnceWith(11);
      binding.realLookup.mockResolvedValueOnce({ errno: 0, fd: 12, stat: { ...invalid, dev: 9n, mtimeSec: 1n } });
      await expect(fs.lookup(fs.root, name)).rejects.toMatchObject({ code: "ENOTSUP" });
      expect(binding.realClose.mock.calls).toEqual([[11], [12]]);
    } else {
      const entry = await fs.lookup(fs.root, name);
      try {
        binding.realGetattr.mockResolvedValue({ errno: 0, stat: invalid });
        await expect(fs.getattr(entry.ino)).rejects.toMatchObject({ code: "ENOTSUP" });
      } finally { await fs.forget(entry.ino, 1); }
    }
    expect(binding.realOpen).not.toHaveBeenCalled();
  } finally { await fs.destroy(); }
});

for (const timestamp of [0n, 1n]) test(`native timestamps ${timestamp} do not grant conditional metadata mutation authority`, async () => {
  const binding = { ...nativeRealBinding(), realSetattr: vi.fn<NativeRealBinding["realSetattr"]>(async () => ({ errno: 0 })) };
  const stat = nativeRealStat({ ino: 2n, mode: 0o100640, size: 8n, atimeSec: timestamp, mtimeSec: timestamp, ctimeSec: timestamp });
  binding.realLookup.mockResolvedValue({ errno: 0, fd: 11, stat });
  binding.realGetattr.mockResolvedValue({ errno: 0, stat });
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/machine");
  const entry = await fs.lookup(fs.root, name);
  try {
    expect(entry.attr).toMatchObject({ size: 8n, ino: 2n, mtimeNs: timestamp * 1_000_000_000n, atomicPublication: false, conditionalRemoval: false });
    await expect(fs.setattr!(entry.ino, { mode: 0o700 }, undefined, { expected: entry.attr.revision! })).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(binding.realSetattr).not.toHaveBeenCalled();
    expect((await fs.getattr(entry.ino)).mode! & 0o777).toBe(0o640);
  } finally { await fs.forget(entry.ino, 1); await fs.destroy(); }
});

test("retains native aliases and distinguishes adjacent bigint identifiers even with zero timestamps", async () => {
  const binding = nativeRealBinding();
  const stat = nativeRealStat({ dev: 9007199254740993n, ino: 9007199254740992n, mode: 0o100640 });
  binding.realLookup.mockResolvedValueOnce({ errno: 0, fd: 11, stat })
    .mockResolvedValueOnce({ errno: 0, fd: 12, stat })
    .mockResolvedValueOnce({ errno: 0, fd: 13, stat: { ...stat, ino: stat.ino + 1n } });
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/machine");
  try {
    const first = await fs.lookup(fs.root, name);
    const alias = await fs.lookup(fs.root, new TextEncoder().encode("alias"));
    const other = await fs.lookup(fs.root, new TextEncoder().encode("other"));
    expect(first.attr).toMatchObject({ dev: stat.dev, ino: stat.ino, ctimeNs: 0n, mtimeNs: 0n });
    expect(first.attr.changeVersion).toBeUndefined();
    expect(await fs.sameInode!(first.ino, alias.ino)).toBe(true);
    expect(await fs.sameInode!(first.ino, other.ino)).toBe(false);
    await fs.forget(first.ino, 1);
    expect(binding.realClose.mock.calls).toEqual([[12]]);
    await fs.forget(alias.ino, 1);
    expect(binding.realClose.mock.calls).toEqual([[12], [11]]);
    await fs.forget(other.ino, 1);
    expect(binding.realClose.mock.calls).toEqual([[12], [11], [13]]);
  } finally { await fs.destroy(); }
});
