import { afterEach, expect, it, vi } from "vitest";
import { createFs } from "../testing/filesystem.js";
import { runRalph } from "./run/ralph.js";

const host = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("#ralph-filesystem", () => ({ openDefaultFileSystem: host.open }));
afterEach(() => vi.clearAllMocks());
const options = {
  cwd: "/repo",
  homeDir: "/home/test",
  docPath: "/repo/plan.md",
  archive: false,
  runAgent: async () => ({ stdout: "", stderr: "", exitCode: 0 })
};

it.each([false, true])("retires only its default filesystem (borrowed=%s)", async (borrowed) => {
  const fs = await createFs({ "/repo/plan.md": "---\nagent: codex\niterations: 1\n---\nBuild." });
  const destroy = vi.spyOn(fs, "destroy");
  host.open.mockResolvedValue(fs);
  await runRalph({ ...options, ...(borrowed ? { fs } : {}) });
  expect(destroy).toHaveBeenCalledTimes(borrowed ? 0 : 1);
});

it("closes default storage after lookup fails and preserves the original error", async () => {
  const fs = await createFs();
  const failure = new Error("lookup failed");
  fs.lookup = async () => {
    throw failure;
  };
  const destroy = vi.spyOn(fs, "destroy").mockRejectedValue(new Error("close failed"));
  host.open.mockResolvedValue(fs);
  try {
    await expect(runRalph(options)).rejects.toBe(failure);
    expect(destroy).toHaveBeenCalledOnce();
  } finally {
    destroy.mockRestore();
  }
});
