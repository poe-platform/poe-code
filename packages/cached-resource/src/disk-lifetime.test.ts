import { afterEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile, mkdirFusePath, statFusePath } from "@poe-platform/safe-fs/runtime-core";
import { loadFromDisk, persist, removeFromDisk } from "./disk-cache.js";
import { createCachedResource } from "./create-cached-resource.js";
const { open } = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("#cached-resource-filesystem", () => ({ openDefaultFileSystem: open }));
afterEach(() => open.mockReset());
const config = { cacheDir: "/cache", cacheName: "data", staleTtl: 60000, freshTtl: 30000, fetchTimeout: 1000, apiEndpoint: "https://test.local" };

it.each(["read", "write", "remove"] as const)("owns a native host session for each disk %s", async operation => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/cache");
  await writeFuseFile(fs, "/cache/data.json", new TextEncoder().encode(JSON.stringify({ data: "cached", timestamp: Date.now() })));
  const destroy = vi.spyOn(fs, "destroy");
  open.mockResolvedValue(fs);
  if (operation === "read") expect(await loadFromDisk(config, {})).toMatchObject({ data: "cached" });
  else if (operation === "write") await persist("fresh", config, {});
  else await removeFromDisk(config, {});
  expect(open).toHaveBeenCalledWith("/");
  expect(destroy).toHaveBeenCalledOnce();
});

it("closes an owned session after a failed read and leaves borrowed sessions usable", async () => {
  const fs = createMemoryFuseFileSystem();
  const destroy = vi.spyOn(fs, "destroy");
  open.mockResolvedValue(fs);
  expect(await loadFromDisk(config, {})).toBeNull();
  expect(destroy).toHaveBeenCalledOnce();
  const borrowed = createMemoryFuseFileSystem();
  try {
    const closeBorrowed = vi.spyOn(borrowed, "destroy");
    await persist("value", config, { fs: borrowed });
    expect(await loadFromDisk(config, { fs: borrowed })).toMatchObject({ data: "value" });
    expect(await readFuseFile(borrowed, "/cache/data.json")).not.toHaveLength(0);
    await removeFromDisk(config, { fs: borrowed });
    expect(closeBorrowed).not.toHaveBeenCalled();
  } finally { await borrowed.destroy(); }
});

it("does not acquire a host session until an asynchronous disk operation starts", async () => {
  const resource = createCachedResource("bundled", config);
  expect(resource.stats().memoryCacheSize).toBe(0);
  expect(open).not.toHaveBeenCalled();
});

it("refuses to clear an empty directory occupying the cache-file name", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/cache/data.json", { recursive: true });
    await expect(removeFromDisk(config, { fs })).rejects.toMatchObject({ code: "EISDIR" });
    expect((await statFusePath(fs, "/cache/data.json")).type).toBe("directory");
  } finally { await fs.destroy(); }
});

it.each(["read", "write"] as const)("reports host acquisition failure before best-effort %s", async operation => {
  const failure = new Error("host filesystem unavailable");
  open.mockRejectedValue(failure);
  await expect(operation === "read" ? loadFromDisk(config, {}) : persist("value", config, {})).rejects.toBe(failure);
});
