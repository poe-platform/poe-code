import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { openHostSourceFileSystem } from "#safe-js-platform";
import { withFileSystem } from "./filesystem.js";
vi.mock("#safe-js-platform", async importOriginal => ({
  ...await importOriginal<typeof import("#safe-js-platform")>(),
  openHostSourceFileSystem: vi.fn()
}));
it("borrows supplied cores and closes owned cores after asynchronous work", async () => {
  const fs = createMemoryFuseFileSystem(), destroy = vi.spyOn(fs, "destroy");
  expect(await withFileSystem(fs, async core => core)).toBe(fs);
  expect(destroy).not.toHaveBeenCalled();
  vi.mocked(openHostSourceFileSystem).mockResolvedValueOnce(fs);
  await withFileSystem(undefined, async core => {
    expect(core).toBe(fs);
    await Promise.resolve();
    expect(destroy).not.toHaveBeenCalled();
  });
  expect(destroy).toHaveBeenCalledOnce();
});
it("preserves the operation error over a failing owned close", async () => {
  const fs = createMemoryFuseFileSystem(), primary = new Error("operation failed");
  vi.spyOn(fs, "destroy").mockRejectedValue(new Error("close failed"));
  vi.mocked(openHostSourceFileSystem).mockResolvedValueOnce(fs);
  await expect(withFileSystem(undefined, async () => { throw primary; })).rejects.toBe(primary);
});
