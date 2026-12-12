import { expect, it, vi, afterEach } from "vitest";
import { createFs } from "../testing/filesystem.js";
import { symlinkFusePath } from "@poe-platform/safe-fs/runtime-core";
import { isDirectExecution } from "./direct-execution.js";

it("resolves a direct entrypoint through its supplied filesystem", async () => {
  const fs = await createFs({ "/repo/my cli.js": "" });
  await symlinkFusePath(fs, "/repo/my cli.js", "/repo/cli");
  expect(await isDirectExecution("file:///repo/my%20cli.js", ["node", "/repo/cli"], fs)).toBe(true);
  expect(await isDirectExecution("https://example.com/cli", ["node", "/repo/cli"], fs)).toBe(false);
  expect(await isDirectExecution("file:///repo/missing.js", ["node", "/repo/cli"], fs)).toBe(false);
});

it("reports owned-core cleanup failure after resolving a direct invocation", async () => {
  const fs = await createFs({ "/repo/cli.js": "" });
  open.mockResolvedValue(fs);
  const error = new Error("direct entry cleanup failed");
  const destroy = vi.spyOn(fs, "destroy").mockRejectedValue(error);
  try {
    await expect(isDirectExecution("file:///repo/cli.js", ["node", "/repo/cli.js"])).rejects.toBe(
      error
    );
  } finally {
    destroy.mockRestore();
  }
});

it("keeps an unresolved invocation false when owned-core cleanup also fails", async () => {
  const fs = await createFs();
  open.mockResolvedValue(fs);
  const destroy = vi.spyOn(fs, "destroy").mockRejectedValue(new Error("cleanup failed"));
  try {
    await expect(
      isDirectExecution("file:///repo/missing.js", ["node", "/repo/missing.js"])
    ).resolves.toBe(false);
    expect(destroy).toHaveBeenCalledOnce();
  } finally {
    destroy.mockRestore();
  }
});

const { open } = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("#superintendent-filesystem", () => ({
  openDefaultFileSystem: open,
  defaultCwd: () => "/repo"
}));
afterEach(() => open.mockReset());
