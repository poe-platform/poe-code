import { setattrFusePath, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { createFs } from "../testing/filesystem.js";
import { describe, expect, it, vi } from "vitest";
import { runGaslightDaemon } from "./daemon.js";
function plan(kind: string, readiness: string, title: string): string {
  return `---\nkind: ${kind}\nreadiness: ${readiness}\n---\n# ${title}\n`;
}
describe("runGaslightDaemon", () => {
  it("runs newest ready regular plans first and excludes drafts and pipeline plans", async () => {
    const volume = await createFs({
      "/repo/docs/plans/01-first.md": plan("plan", "ready", "First"),
      "/repo/docs/plans/02-draft.md": plan("plan", "draft", "Draft"),
      "/repo/docs/plans/03-pipeline.md": plan("pipeline", "ready", "Pipeline"),
      "/repo/docs/plans/04-second.md": plan("plan", "ready", "Second")
    });
    await setattrFusePath(volume, "/repo/docs/plans/01-first.md", {
      atimeNs: BigInt(new Date(2000).getTime()) * 1000000n,
      mtimeNs: BigInt(new Date(2000).getTime()) * 1000000n
    });
    await setattrFusePath(volume, "/repo/docs/plans/04-second.md", {
      atimeNs: BigInt(new Date(1000).getTime()) * 1000000n,
      mtimeNs: BigInt(new Date(1000).getTime()) * 1000000n
    });
    const run = vi.fn().mockResolvedValue({ rounds: [], plans: [] });
    const controller = new AbortController();
    const result = await runGaslightDaemon({
      cwd: "/repo",
      homeDir: "/home/test",
      planDirectory: "docs/plans",
      agent: "codex",
      fs: volume,
      run,
      signal: controller.signal,
      wait: async () => controller.abort()
    });
    expect(run.mock.calls.map(([options]) => options.planPaths)).toEqual([
      ["docs/plans/01-first.md"],
      ["docs/plans/04-second.md"]
    ]);
    expect(run.mock.calls.every(([options]) => options.archive === true)).toBe(true);
    expect(result.completedPlans).toBe(2);
  });
  it("polls again after an empty scan and processes a newly ready plan", async () => {
    const volume = await createFs({ "/repo/docs/plans/.keep": "" });
    const run = vi.fn().mockResolvedValue({ rounds: [], plans: [] });
    const controller = new AbortController();
    let waits = 0;
    await runGaslightDaemon({
      cwd: "/repo",
      homeDir: "/home/test",
      planDirectory: "docs/plans",
      agent: "codex",
      fs: volume,
      run,
      signal: controller.signal,
      wait: async () => {
        waits += 1;
        if (waits === 1) {
          await writeFuseFile(
            volume,
            "/repo/docs/plans/new.md",
            new TextEncoder().encode(plan("plan", "ready", "New"))
          );
        } else {
          controller.abort();
        }
      }
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ planPaths: ["docs/plans/new.md"] }));
  });
  it("reports scans and completed plans", async () => {
    const volume = await createFs({
      "/repo/docs/plans/work.md": plan("plan", "ready", "Work")
    });
    const controller = new AbortController();
    const onEvent = vi.fn();
    await runGaslightDaemon({
      cwd: "/repo",
      homeDir: "/home/test",
      planDirectory: "docs/plans",
      agent: "codex",
      fs: volume,
      run: vi.fn().mockResolvedValue({ rounds: [], plans: [] }),
      signal: controller.signal,
      wait: async () => controller.abort(),
      onEvent
    });
    expect(onEvent).toHaveBeenCalledWith({ type: "scan.finished", readyPlans: 1 });
    expect(onEvent).toHaveBeenCalledWith({
      type: "plan.finished",
      planPath: "docs/plans/work.md"
    });
  });
  it("keeps running when one plan fails", async () => {
    const volume = await createFs({
      "/repo/docs/plans/first.md": plan("plan", "ready", "First"),
      "/repo/docs/plans/second.md": plan("plan", "ready", "Second")
    });
    await setattrFusePath(volume, "/repo/docs/plans/first.md", {
      atimeNs: BigInt(new Date(2000).getTime()) * 1000000n,
      mtimeNs: BigInt(new Date(2000).getTime()) * 1000000n
    });
    await setattrFusePath(volume, "/repo/docs/plans/second.md", {
      atimeNs: BigInt(new Date(1000).getTime()) * 1000000n,
      mtimeNs: BigInt(new Date(1000).getTime()) * 1000000n
    });
    const controller = new AbortController();
    const onEvent = vi.fn();
    const run = vi
      .fn()
      .mockRejectedValueOnce(new Error("agent failed"))
      .mockResolvedValueOnce({ rounds: [], plans: [] });
    const result = await runGaslightDaemon({
      cwd: "/repo",
      homeDir: "/home/test",
      planDirectory: "docs/plans",
      agent: "codex",
      fs: volume,
      run,
      signal: controller.signal,
      wait: async () => controller.abort(),
      onEvent
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(result.completedPlans).toBe(1);
    expect(onEvent).toHaveBeenCalledWith({
      type: "plan.failed",
      planPath: "docs/plans/first.md",
      error: "agent failed"
    });
  });
});
