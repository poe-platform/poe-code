import { afterEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { initMemory } from "./init.js";

const host = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("#memory-platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./platform.js")>()),
  openDefaultFileSystem: host.open
}));
afterEach(() => vi.clearAllMocks());

it.each([false, true])(
  "retires only the owned host after initialization (borrowed=%s)",
  async (borrowed) => {
    const fs = createMemoryFuseFileSystem();
    host.open.mockResolvedValue(fs);
    const destroy = vi.spyOn(fs, "destroy");
    try {
      await initMemory("/repo/memory", borrowed ? { fs } : {});
      expect(host.open).toHaveBeenCalledTimes(borrowed ? 0 : 1);
      expect(destroy).toHaveBeenCalledTimes(borrowed ? 0 : 1);
    } finally {
      await fs.destroy();
    }
  }
);

it("preserves initialization failure over owned host cleanup failure", async () => {
  const fs = createMemoryFuseFileSystem();
  const primary = new Error("create failed");
  vi.spyOn(fs, "create").mockRejectedValue(primary);
  const destroy = vi.spyOn(fs, "destroy").mockRejectedValue(new Error("close failed"));
  host.open.mockResolvedValue(fs);
  try {
    await expect(initMemory("/repo/memory")).rejects.toBe(primary);
    expect(destroy).toHaveBeenCalledOnce();
  } finally {
    destroy.mockRestore();
    await fs.destroy();
  }
});

it("reports owned host cleanup failure after successful initialization", async () => {
  const fs = createMemoryFuseFileSystem();
  const failure = new Error("close failed");
  const destroy = vi.spyOn(fs, "destroy").mockRejectedValue(failure);
  host.open.mockResolvedValue(fs);
  try {
    await expect(initMemory("/repo/memory")).rejects.toBe(failure);
  } finally {
    destroy.mockRestore();
    await fs.destroy();
  }
});
