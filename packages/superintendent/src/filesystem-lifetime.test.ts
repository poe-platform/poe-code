import { afterEach, expect, it, vi } from "vitest";
import { createFs } from "../testing/filesystem.js";
import { runLoop } from "./runtime/loop.js";
import { runSuperintendentSequence } from "./runtime/sequence.js";
import { isDirectExecution } from "./direct-execution.js";

const host = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("#superintendent-filesystem", () => ({
  openDefaultFileSystem: host.open,
  defaultCwd: () => "/repo",
  defaultHome: () => "/home/test"
}));
afterEach(() => vi.clearAllMocks());

const document = [
  "---",
  "kind: superintendent",
  "version: 1",
  "builder:",
  "  agent: codex",
  "  prompt: Build",
  "superintendent:",
  "  agent: codex",
  "  prompt: Review",
  "owner:",
  "  agent: codex",
  "  prompt: Approve",
  "status:",
  "  state: completed",
  "  round: 1",
  "  review_turn: 0",
  "---",
  "## Task Board",
  "- [x] Done"
].join("\n");

it.each([false, true])(
  "loop releases owned filesystems and borrows injected filesystems (%s)",
  async (borrowed) => {
    const fs = await createFs({ "/repo/plan.md": document });
    host.open.mockResolvedValue(fs);
    const destroy = vi.spyOn(fs, "destroy");
    const result = await runLoop({
      docPath: "plan.md",
      cwd: "/repo",
      homeDir: "/home/test",
      ...(borrowed ? { fs } : {})
    });
    expect(result.stopReason).toBe("completed");
    expect(destroy).toHaveBeenCalledTimes(borrowed ? 0 : 1);
  }
);

it("loop preserves its primary read failure while closing an owned filesystem", async () => {
  const fs = await createFs();
  const primary = new Error("read refused");
  vi.spyOn(fs, "lookup").mockRejectedValue(primary);
  const destroy = vi.spyOn(fs, "destroy").mockRejectedValueOnce(new Error("cleanup refused"));
  host.open.mockResolvedValue(fs);
  await expect(runLoop("/repo/absent.md")).rejects.toBe(primary);
  expect(destroy).toHaveBeenCalledOnce();
});

it("sequence passes its single owned filesystem to the loop and retires it once", async () => {
  const fs = await createFs({ "/repo/plan.md": document });
  host.open.mockResolvedValue(fs);
  const destroy = vi.spyOn(fs, "destroy");
  const result = await runSuperintendentSequence({
    docs: ["plan.md"],
    cwd: "/repo",
    homeDir: "/home/test",
    runAgent: vi.fn(),
    runPlan: async (options) => {
      expect(options.fs).toBe(fs);
      return runLoop(options);
    }
  });
  expect(result.status).toBe("completed");
  expect(host.open).toHaveBeenCalledOnce();
  expect(destroy).toHaveBeenCalledOnce();
});

it("sequence releases its owned filesystem if a queue observer throws", async () => {
  const fs = await createFs();
  host.open.mockResolvedValue(fs);
  const destroy = vi.spyOn(fs, "destroy");
  const reason = new Error("observer failed");
  await expect(
    runSuperintendentSequence({
      docs: [],
      cwd: "/repo",
      homeDir: "/home/test",
      runAgent: vi.fn(),
      onQueueChange() {
        throw reason;
      }
    })
  ).rejects.toBe(reason);
  expect(destroy).toHaveBeenCalledOnce();
});

it.each([false, true])(
  "entrypoint detection releases only its owned filesystem (%s)",
  async (borrowed) => {
    const fs = await createFs({ "/repo/cli.js": "" });
    host.open.mockResolvedValue(fs);
    const destroy = vi.spyOn(fs, "destroy");
    expect(
      await isDirectExecution(
        "file:///repo/cli.js",
        ["node", "/repo/cli.js"],
        borrowed ? fs : undefined
      )
    ).toBe(true);
    expect(destroy).toHaveBeenCalledTimes(borrowed ? 0 : 1);
  }
);
