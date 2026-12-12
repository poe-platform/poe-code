import { afterEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { mkdirFusePath, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { runExperimentLoop } from "./run/loop.js";
import { createExperimentDoc } from "./testing/simulation.js";

const host = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("#experiment-platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./platform.js")>()),
  openDefaultFileSystem: host.open
}));
afterEach(() => vi.clearAllMocks());

it.each([false, true])(
  "retires only the owned filesystem after a completed run (borrowed=%s)",
  async (borrowed) => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/repo");
    await writeFuseFile(fs, "/repo/plan.md", new TextEncoder().encode(createExperimentDoc()));
    host.open.mockResolvedValue(fs);
    const destroy = vi.spyOn(fs, "destroy");
    try {
      await expect(
        runExperimentLoop({
          fs: borrowed ? fs : undefined,
          cwd: "/repo",
          homeDir: "/home/test",
          docPath: "plan.md",
          maxExperiments: 0,
          runAgent: vi.fn(),
          git: { currentHash: async () => "baseline", reset: async () => {} },
          exec: vi.fn()
        })
      ).resolves.toMatchObject({ stopReason: "max_experiments" });
      expect(destroy).toHaveBeenCalledTimes(borrowed ? 0 : 1);
    } finally {
      await fs.destroy();
    }
  }
);

it("preserves a run-log setup failure over an owned filesystem close failure", async () => {
  const fs = createMemoryFuseFileSystem();
  const primary = new Error("lookup failed");
  fs.getattr = async () => {
    throw primary;
  };
  const destroy = vi.spyOn(fs, "destroy").mockRejectedValue(new Error("close failed"));
  host.open.mockResolvedValue(fs);
  try {
    await expect(
      runExperimentLoop({
        cwd: "/repo",
        homeDir: "/home/test",
        docPath: "plan.md",
        runAgent: vi.fn()
      })
    ).rejects.toBe(primary);
    expect(destroy).toHaveBeenCalledOnce();
  } finally {
    destroy.mockRestore();
    await fs.destroy();
  }
});
