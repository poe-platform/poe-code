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
    expect(before.revision).toBeDefined();
    expect(before).toMatchObject({ size: 5n, mtimeNs: 1_000_000_000n });

    clock.mockReturnValue(32_000);
    f.setContent("second");
    const refreshed = await openFuseFile(fs, path, { flag: "r" });
    const after = await fs.getattr(refreshed.ino, refreshed.fh);
    expect(after.revision).toBeDefined();
    expect(after.revision).not.toBe(before.revision);
    expect(await fs.getattr(original.ino, original.fh, { expected: before.revision })).toEqual(before);
    await expect(fs.getattr(refreshed.ino, refreshed.fh, { expected: before.revision })).rejects.toMatchObject({ code: "EAGAIN" });
    await expect(fs.getattr(original.ino, original.fh, { expected: after.revision })).rejects.toMatchObject({ code: "EAGAIN" });
    await expect(fs.getattr(original.ino, undefined, { expected: before.revision })).rejects.toMatchObject({ code: "EAGAIN" });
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

it("qualifies receipts by resource and filesystem while sharing aliases and cached snapshots", async () => {
  const f = fixture();
  const options = { servers: [{ name: "a", url: "https://a/mcp" }], fetch: f.fetch };
  const fs = createMcpFileSystem(options), other = createMcpFileSystem(options);
  const first = await openFuseFile(fs, "/a/resources/memo/one/~value", { flag: "r" });
  const alias = await openFuseFile(fs, "/resources/a/memo/one/~value", { flag: "r" });
  const sibling = await openFuseFile(fs, "/a/resources/memo/one/child", { flag: "r" });
  const foreign = await openFuseFile(other, "/a/resources/memo/one/~value", { flag: "r" });
  const tool = await openFuseFile(fs, "/a/tools/echo", { flag: "r" });
  try {
    const receipt = (await fs.getattr(first.ino, first.fh)).revision;
    expect(receipt).toBeDefined();
    expect((await fs.getattr(alias.ino, alias.fh)).revision).toBe(receipt);
    await expect(fs.getattr(sibling.ino, sibling.fh, { expected: receipt })).rejects.toMatchObject({ code: "EAGAIN" });
    await expect(other.getattr(foreign.ino, foreign.fh, { expected: receipt })).rejects.toMatchObject({ code: "EAGAIN" });
    const script = await fs.getattr(tool.ino, tool.fh);
    expect(script.revision).toBeDefined();
    expect(await fs.getattr(tool.ino, tool.fh, { expected: script.revision })).toEqual(script);
  } finally {
    await Promise.all([first.release(), alias.release(), sibling.release(), foreign.release(), tool.release()]);
    await Promise.all([fs.destroy(), other.destroy()]);
  }
});
