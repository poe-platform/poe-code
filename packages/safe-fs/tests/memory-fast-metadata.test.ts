import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
import { mkdirFusePath, removeFusePath } from "../src/fs/fuse-path-mutations.js";
import { openFuseFile, readFuseFile, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

afterEach(() => vi.restoreAllMocks());

test("native writes use operation time even when the clock was zero at module load", async () => {
  vi.resetModules();
  const clock = vi.spyOn(Date, "now").mockReturnValue(0);
  const { createMemoryFuseFileSystem } = await import("../src/fs/memory/index.js");
  clock.mockReturnValue(1000);
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/dir");
    for (let index = 0; index < 20; index++) {
      const now = 2000 + index;
      clock.mockReturnValue(now);
      await writeFuseFile(fs, `/dir/file${index}`, Uint8Array.of(1));
      const stat = await statFusePath(fs, `/dir/file${index}`);
      assert.equal(stat.mtimeNs, BigInt(now) * 1000000n);
      assert.equal(stat.ctimeNs, BigInt(now) * 1000000n);
      assert.equal(stat.birthtimeNs, BigInt(now) * 1000000n);
    }
    clock.mockReturnValue(3000);
    const file = await openFuseFile(fs, "/dir/redirect", { flag: "w" });
    assert.equal((await fs.getattr(file.ino, file.fh)).birthtimeNs, 3000000000n);
    clock.mockReturnValue(4000);
    await fs.write!(file.ino, file.fh, 0n, Uint8Array.of(1));
    assert.equal((await fs.getattr(file.ino, file.fh)).mtimeNs, 4000000000n);
    clock.mockReturnValue(5000);
    await fs.write!(file.ino, file.fh, 1n, Uint8Array.of(2));
    await file.release();
    assert.equal((await statFusePath(fs, "/dir/redirect")).mtimeNs, 5000000000n);
    clock.mockReturnValue(6000);
    await readFuseFile(fs, "/dir/redirect");
    assert.equal((await statFusePath(fs, "/dir/redirect")).atimeNs, 6000000000n);
    clock.mockReturnValue(7000);
    await mkdirFusePath(fs, "/dir/nested/child", { recursive: true });
    assert.equal((await statFusePath(fs, "/dir/nested/child")).mtimeNs, 7000000000n);
    clock.mockReturnValue(8000);
    await removeFusePath(fs, "/dir/nested", { recursive: true });
    assert.equal((await statFusePath(fs, "/dir")).mtimeNs, 8000000000n);
  } finally { await fs.destroy(); }
});
