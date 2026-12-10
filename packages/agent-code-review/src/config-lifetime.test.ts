import { afterEach, expect, it, vi } from "vitest";
import { createFs } from "../../../tests/helpers/config-filesystem.js";
import {
  loadDefaultPoeCodeAgent,
  loadCodeReviewRuntimeConfig,
  resolveCodeReviewRuntimeOptions
} from "./config.js";
const host = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@poe-code/safe-fs/fs/real", () => ({ openRealFuseFileSystem: host.open }));
afterEach(() => vi.clearAllMocks());
it.each([false, true])(
  "default-agent config retires owned cores and borrows caller cores (%s)",
  async (borrowed) => {
    const fs = await createFs({
      "/home/test/.poe-code/config.json": '{"core":{"defaultAgent":"codex"}}'
    });
    host.open.mockResolvedValue(fs);
    const destroy = vi.spyOn(fs, "destroy");
    expect(
      await loadDefaultPoeCodeAgent({
        cwd: "/repo",
        homeDir: "/home/test",
        env: {},
        ...(borrowed ? { fs } : {})
      })
    ).toBe("codex");
    expect(destroy).toHaveBeenCalledTimes(borrowed ? 0 : 1);
  }
);
it.each([
  loadCodeReviewRuntimeConfig,
  () =>
    resolveCodeReviewRuntimeOptions({ cwd: "/repo", prUrl: "https://github.com/org/repo/pull/1" })
])("runtime config retires its owned core after a read failure", async (run) => {
  const fs = await createFs();
  const failure = new Error("read denied");
  vi.spyOn(fs, "lookup").mockRejectedValue(failure);
  const destroy = vi.spyOn(fs, "destroy").mockRejectedValueOnce(new Error("cleanup denied"));
  host.open.mockResolvedValue(fs);
  await expect(run("/repo")).rejects.toBe(failure);
  expect(destroy).toHaveBeenCalledOnce();
});
