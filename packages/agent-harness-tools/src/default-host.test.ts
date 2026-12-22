import { expect, it, vi } from "vitest";
import { vol } from "memfs";
import { registerExecutionEnvFactory } from "./execution-env.js";
import { resolvePoeCommandExecution } from "./poe-command-execution.js";

vi.mock("node:fs/promises", async () => (await import("memfs")).fs.promises);
vi.mock("@poe-platform/safe-fs/fs/real", () => ({
  openRealFuseFileSystem: () => { throw new Error("Native filesystem unavailable"); }
}));

it("launches host commands without a native filesystem addon", async () => {
  vi.stubEnv("VITEST", "false");
  vol.fromJSON({ "/home/test/.poe-code/config.json": JSON.stringify({ runtime: { type: "host" } }) });
  vol.mkdirSync("/repo", { recursive: true });
  registerExecutionEnvFactory({ type: "host", supportsDetach: false, supportsWorkspaceTransfer: false,
    open: vi.fn(), attach: vi.fn()
  });
  try {
    const execution = await resolvePoeCommandExecution({
      cwd: "/repo", env: {}, argv: ["claude", "--version"], tool: "claude",
      context: { homeDir: "/home/test" }
    });
    expect(execution.factory.type).toBe("host");
    expect(execution.openSpec.runtime).toEqual({ type: "host" });
    expect(execution.detach).toBe(false);
    expect(await execution.state.jobs.list()).toEqual([]);
    await execution.state.jobs.put({
      id: "portable-job", env_id: "host", env_kind: "host", tool: "claude",
      argv: ["claude", "--version"], cwd: "/repo", status: "pending",
      started_at: "2026-12-21T00:00:00.000Z"
    });
    expect((await execution.state.jobs.get("portable-job"))?.status).toBe("pending");
  } finally {
    vi.unstubAllEnvs();
    vol.reset();
  }
});
