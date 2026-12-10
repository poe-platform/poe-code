import { afterEach, expect, it, vi } from "vitest";
import { createFs } from "../../../tests/helpers/fuse-filesystem.js";
import { runPipeline } from "./run/pipeline.js";
import { resolvePlanPaths } from "./plan/discovery.js";

const host = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("#pipeline-filesystem", () => ({ openDefaultFileSystem: host.open }));
afterEach(() => vi.clearAllMocks());
const options = {
  cwd: "/repo",
  homeDir: "/home/test",
  agent: "codex",
  plan: "/repo/plan.md",
  archive: false,
  runAgent: async () => ({ stdout: "", stderr: "", exitCode: 0 })
};

it.each([false, true])("retires only its default filesystem (borrowed=%s)", async (borrowed) => {
  const fs = await createFs({
    "/repo/plan.md": "---\nkind: pipeline\nversion: 1\ntasks: []\n---\n"
  });
  const destroy = vi.spyOn(fs, "destroy");
  host.open.mockResolvedValue(fs);
  await runPipeline({ ...options, ...(borrowed ? { fs } : {}) });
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
    await expect(runPipeline(options)).rejects.toBe(failure);
    expect(destroy).toHaveBeenCalledOnce();
  } finally {
    destroy.mockRestore();
  }
});

it("retires a default host after standalone plan discovery", async () => {
  const fs = await createFs({
    "/repo/plan.md": "---\nkind: pipeline\nversion: 1\ntasks: []\n---\n"
  });
  const destroy = vi.spyOn(fs, "destroy");
  host.open.mockResolvedValue(fs);
  await expect(resolvePlanPaths(options)).resolves.toEqual(["/repo/plan.md"]);
  expect(destroy).toHaveBeenCalledOnce();
});

it("preserves an asynchronous selection failure over host cleanup failure", async () => {
  const fs = await createFs({
    "/repo/docs/plans/plan.md": "---\nkind: pipeline\nversion: 1\ntasks: []\n---\n"
  });
  const failure = new Error("selection failed");
  const destroy = vi.spyOn(fs, "destroy").mockRejectedValue(new Error("close failed"));
  host.open.mockResolvedValue(fs);
  try {
    await expect(
      resolvePlanPaths({
        ...options,
        plan: undefined,
        selectPlans: async () => {
          throw failure;
        }
      })
    ).rejects.toBe(failure);
    expect(destroy).toHaveBeenCalledOnce();
  } finally {
    destroy.mockRestore();
  }
});
