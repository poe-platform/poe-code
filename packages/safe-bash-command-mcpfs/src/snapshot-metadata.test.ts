import { expect, it, vi } from "vitest";
import { openFuseFile } from "@poe-code/safe-fs/core";
import { createMcpFileSystem } from "./index.js";
import { fixture } from "./fixture.js";

it.each([0, 256])("retains resource bytes, size and mtime across refreshes with %i cache entries", async maxCacheEntries => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
  const f = fixture();
  const fs = createMcpFileSystem({ servers: [{ name: "a", url: "https://a/mcp" }], fetch: f.fetch, limits: { maxCacheEntries } });
  const path = "/a/resources/memo/one/~value";
  try {
    const original = await openFuseFile(fs, path, { flag: "r" });
    const before = await fs.getattr(original.ino, original.fh);
    expect(before).toMatchObject({ size: 5n, mtimeNs: 1_000_000_000n });

    clock.mockReturnValue(32_000);
    f.setContent("second");
    const refreshed = await openFuseFile(fs, path, { flag: "r" });
    expect(await fs.getattr(refreshed.ino, refreshed.fh)).toMatchObject({ size: 6n, mtimeNs: 32_000_000_000n });
    expect(await fs.getattr(original.ino)).toMatchObject({ size: 6n, mtimeNs: 32_000_000_000n });
    expect(new TextDecoder().decode(await fs.read(original.ino, original.fh, 0n, 99))).toBe("first");
    expect(new TextDecoder().decode(await fs.read(refreshed.ino, refreshed.fh, 0n, 99))).toBe("second");
    expect(await fs.getattr(original.ino, original.fh)).toEqual(before);

    clock.mockReturnValue(33_000);
    const unchanged = await openFuseFile(fs, path, { flag: "r" });
    expect(await fs.getattr(unchanged.ino, unchanged.fh)).toEqual(await fs.getattr(refreshed.ino, refreshed.fh));
    expect(f.calls.filter(call => call.method === "resources/read")).toHaveLength(maxCacheEntries ? 2 : 3);
    await unchanged.release();
    await refreshed.release();
    await original.release();
    await expect(fs.getattr(original.ino, original.fh)).rejects.toMatchObject({ code: "EBADF" });
  } finally { await fs.destroy(); clock.mockRestore(); }
});
