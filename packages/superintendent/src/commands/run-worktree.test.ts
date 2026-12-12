import { mkdirFusePath, rmdirFusePath, statFusePath } from "@poe-platform/safe-fs/runtime-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFs } from "../../testing/filesystem.js";
import { FsError } from "@poe-platform/safe-fs/contracts";
import type { CreateWorktreeOptions } from "@poe-code/worktree";

const worktreeMocks = vi.hoisted(() => ({
  createWorktree: vi.fn(),
  reconcileWorktree: vi.fn(),
  updateWorktreeEntry: vi.fn()
}));
const spawnMock = vi.hoisted(() => vi.fn());

vi.mock("@poe-code/worktree", () => worktreeMocks);
vi.mock("@poe-code/agent-spawn", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/agent-spawn")>();
  return { ...actual, spawn: spawnMock };
});

function createDoc(builderAgent: string): string {
  return [
    "---",
    "kind: superintendent",
    "version: 1",
    "builder:",
    `  agent: ${builderAgent}`,
    "  prompt: |",
    "    Build {{plan.path}}",
    "superintendent:",
    "  agent: claude-code",
    "  prompt: |",
    "    Review {{builder.summary}}",
    "owner:",
    "  agent: claude-code",
    "  prompt: |",
    "    Review {{superintendent.summary}}",
    "status:",
    "  state: in_progress",
    "  round: 0",
    "  review_turn: 0",
    "---",
    "# Plan",
    "",
    "## Task Board",
    "",
    "- [ ] Task",
    ""
  ].join("\n");
}

describe("superintendent run worktree mode", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    spawnMock.mockResolvedValue({ stdout: "", stderr: "", exitCode: 0 });
    worktreeMocks.createWorktree.mockResolvedValue({
      name: "sup-wt",
      path: "/repo/.poe-code/worktrees/sup-wt",
      branch: "poe-code/sup-wt",
      baseBranch: "HEAD",
      createdAt: "2026-06-24T00:00:00.000Z",
      source: "superintendent",
      agent: "codex",
      status: "active",
      sourceCwd: "/repo",
      baseHead: "base123"
    });
    worktreeMocks.reconcileWorktree.mockResolvedValue({
      committed: "none",
      uncommitted: "none",
      removed: true,
      cleanup: "removed_by_agent",
      conflictFiles: []
    });
  });

  it("wraps the whole superintendent loop in one managed worktree", async () => {
    const fs = await createFs({
      "/repo/docs/plans/superintendent.md": createDoc("codex"),
      "/repo/.poe-code/worktrees/sup-wt/docs/plans/superintendent.md": createDoc("codex")
    });
    const runLoop = vi.fn(async () => ({
      state: "completed" as const,
      round: 1,
      reviewTurn: 0,
      maxRounds: 100,
      maxReviewTurns: 5,
      stopReason: "completed" as const
    }));

    const { runSuperintendentCommand } = await import("./run.js");
    const result = await runSuperintendentCommand({
      cwd: "/repo",
      homeDir: "/home/test",
      docPath: "docs/plans/superintendent.md",
      assumeYes: true,
      interactive: false,
      useDashboard: false,
      fs,
      runLoop,
      env: {},
      worktree: true
    });

    expect(worktreeMocks.createWorktree).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: "/repo",
        name: expect.any(String),
        agent: "codex",
        planPath: "/repo/docs/plans/superintendent.md"
      })
    );
    expect(runLoop).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: "/repo/.poe-code/worktrees/sup-wt",
        docPath: "/repo/.poe-code/worktrees/sup-wt/docs/plans/superintendent.md"
      })
    );
    expect(worktreeMocks.reconcileWorktree).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: "/repo",
        name: "sup-wt",
        reconciliationAgent: expect.any(Function)
      })
    );
    const reconciliationAgent =
      worktreeMocks.reconcileWorktree.mock.calls[0]![0].reconciliationAgent;
    await reconciliationAgent({
      phase: "reconcile",
      sourceCwd: "/repo",
      worktree: await worktreeMocks.createWorktree.mock.results[0]!.value,
      prompt: "reconcile",
      summary: {
        committed: "present",
        uncommitted: "none",
        removed: false,
        cleanup: "not_needed",
        conflictFiles: []
      }
    });
    expect(spawnMock).toHaveBeenCalledWith("codex", {
      cwd: "/repo",
      prompt: "reconcile",
      useStdin: true
    });
    expect(result).toMatchObject({
      docPath: "/repo/.poe-code/worktrees/sup-wt/docs/plans/superintendent.md",
      builderAgent: "codex",
      stopReason: "completed"
    });
  });

  it("uses the run filesystem for native worktree registry cleanup", async () => {
    const fs = await createFs({
      "/repo/docs/plans/superintendent.md": createDoc("codex"),
      "/repo/.poe-code/worktrees/sup-wt/docs/plans/superintendent.md": createDoc("codex")
    });
    const lockPath = "/registry.yaml.lock";
    const ownerPath = `${lockPath}/owner`;
    await mkdirFusePath(fs, ownerPath, { recursive: true });
    const destroy = vi.spyOn(fs, "destroy");
    const { runSuperintendentCommand } = await import("./run.js");
    await runSuperintendentCommand({
      cwd: "/repo",
      homeDir: "/home/test",
      docPath: "docs/plans/superintendent.md",
      assumeYes: true,
      interactive: false,
      useDashboard: false,
      fs,
      runLoop: vi.fn(async () => ({
        state: "completed" as const,
        round: 1,
        reviewTurn: 0,
        maxRounds: 100,
        maxReviewTurns: 5,
        stopReason: "completed" as const
      })),
      env: {},
      worktree: true
    });

    const { deps } = worktreeMocks.createWorktree.mock.calls[0]![0] as CreateWorktreeOptions;
    expect(deps.fs).toBe(fs);
    expect(destroy).not.toHaveBeenCalled();
    await expect(rmdirFusePath(deps.fs, lockPath)).rejects.toMatchObject({ code: "ENOTEMPTY" });
    await rmdirFusePath(deps.fs, ownerPath);
    await rmdirFusePath(deps.fs, lockPath);
    await expect(statFusePath(fs, lockPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["ENOENT", "EACCES", "EIO"] as const)("verifies failed-run cleanup conservatively when storage reports %s", async (code) => {
    const fs = await createFs({
      "/repo/docs/plans/superintendent.md": createDoc("codex"),
      "/repo/.poe-code/worktrees/sup-wt/docs/plans/superintendent.md": createDoc("codex")
    });
    const worktreeDeps = {
      fs: await createFs(),
      exec: vi.fn(async (command: string) => {
        if (command === "git rev-parse HEAD") {
          return { stdout: "base123\n", stderr: "" };
        }
        if (command === "git status --porcelain=v1 -z") {
          return { stdout: "", stderr: "" };
        }
        if (command === "git worktree list --porcelain") {
          return { stdout: "", stderr: "" };
        }
        throw new Error(`Unexpected command: ${command}`);
      })
    };
    vi.spyOn(worktreeDeps.fs, "lookup").mockRejectedValue(new FsError(code));
    const runLoop = vi.fn(async () => {
      throw new Error("loop failed");
    });

    const { runSuperintendentCommand } = await import("./run.js");
    await expect(
      runSuperintendentCommand({
        cwd: "/repo",
        homeDir: "/home/test",
        docPath: "docs/plans/superintendent.md",
        assumeYes: true,
        interactive: false,
        useDashboard: false,
        fs,
        runLoop,
        env: {},
        worktree: true,
        worktreeDeps: worktreeDeps as never,
        stderr: { write: vi.fn() } as unknown as NodeJS.WritableStream
      })
    ).rejects.toThrow("loop failed");

    expect(spawnMock).toHaveBeenCalledWith(
      "codex",
      expect.objectContaining({
        cwd: "/repo",
        prompt: expect.stringContaining("produced no worktree changes"),
        useStdin: true
      })
    );
    expect(spawnMock.mock.calls[0]![1]).not.toHaveProperty("mode");
    const update = worktreeMocks.updateWorktreeEntry.mock.calls.at(-1)![2];
    const entry = await worktreeMocks.createWorktree.mock.results[0]!.value;
    expect(update(entry).reconciliation).toMatchObject({
      removed: code === "ENOENT",
      cleanup: code === "ENOENT" ? "removed_by_agent" : "failed"
    });
  });

  it("preserves the worktree when a queued follow-up fails", async () => {
    const fs = await createFs({
      "/repo/plan.md": createDoc("codex"),
      "/repo/.poe-code/worktrees/sup-wt/plan.md": createDoc("codex")
    });
    const deps = {
      fs,
      exec: vi.fn(async (command: string) => ({
        stdout: command === "git rev-parse HEAD" ? "new-head\n" : " M src/feature.ts\0",
        stderr: ""
      }))
    };
    const { runSuperintendentCommand } = await import("./run.js");
    const result = await runSuperintendentCommand({
      cwd: "/repo",
      homeDir: "/home/test",
      docs: ["plan.md"],
      afterEachPlan: ["Review", "Verify"],
      assumeYes: true,
      useDashboard: false,
      fs,
      worktree: true,
      worktreeDeps: deps as never,
      runLoop: async () => ({
        state: "completed",
        round: 1,
        reviewTurn: 0,
        maxRounds: 2,
        maxReviewTurns: 5,
        stopReason: "completed"
      }),
      executeAgent: async () => ({ stdout: "", stderr: "Review failed", exitCode: 1 })
    });
    expect(result.queue?.status).toBe("failed");
    expect(worktreeMocks.reconcileWorktree).not.toHaveBeenCalled();
    expect(worktreeMocks.updateWorktreeEntry).toHaveBeenCalled();
    expect(spawnMock).not.toHaveBeenCalled();
  });
});
