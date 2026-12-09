import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFs } from "../../packages/pipeline/testing/filesystem.js";

const { spawnAutonomousMock, openNativeFs } = vi.hoisted(() => ({ spawnAutonomousMock: vi.fn(), openNativeFs: vi.fn() }));
vi.mock("@poe-code/safe-fs/node", () => ({ openRealFuseFileSystem: openNativeFs }));



vi.mock("./spawn.js", () => ({
  spawn: Object.assign(vi.fn(), {
    autonomous: spawnAutonomousMock
  })
}));

const { runPipelineInit } = await import("./pipeline.js");

const cwd = "/repo";
const homeDir = "/home/test";



describe("SDK pipeline init", () => {
  beforeEach(() => {
    spawnAutonomousMock.mockReset();
    openNativeFs.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("processes two sources successfully", async () => {
    const fs = await createFs({
      "/repo/.poe-code/.keep": "",
      "/repo/docs/plans/alpha.md": "# Alpha\nFirst source.\n",
      "/repo/docs/plans/beta.md": "# Beta\nSecond source.\n"
    });

    const runAgent = vi
      .fn()
      .mockResolvedValueOnce({ stdout: "alpha", stderr: "", exitCode: 0 })
      .mockResolvedValueOnce({ stdout: "beta", stderr: "", exitCode: 0 });
    const onSourceStart = vi.fn();
    const onSourceComplete = vi.fn();

    const result = await runPipelineInit({
      fs,
      agent: "codex",
      model: "gpt-5.2",
      cwd,
      homeDir,
      sources: [
        {
          absolutePath: "/repo/docs/plans/alpha.md",
          relativePath: "alpha.md",
          title: "Alpha"
        },
        {
          absolutePath: "/repo/docs/plans/beta.md",
          relativePath: "beta.md",
          title: "Beta"
        }
      ],
      question: "Initialize the pipeline plans",
      assumeYes: true,
      runAgent,
      onSourceStart,
      onSourceComplete
    });

    expect(result).toEqual({
      stopReason: "done",
      sourcesProcessed: 2
    });
    expect(runAgent).toHaveBeenCalledTimes(2);
    expect(runAgent).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        agent: "codex",
        cwd,
        model: "gpt-5.2"
      })
    );
    expect(runAgent.mock.calls[0]?.[0].prompt).toContain(
      "Edit alpha.md directly"
    );
    expect(runAgent.mock.calls[0]?.[0].prompt).not.toContain("Plan directory:");
    expect(runAgent.mock.calls[0]?.[0].prompt).toContain("Path: alpha.md");
    expect(runAgent.mock.calls[0]?.[0].prompt).toContain("# Alpha\nFirst source.");
    expect(runAgent.mock.calls[0]?.[0].prompt).toContain("Initialize the pipeline plans");
    expect(runAgent.mock.calls[1]?.[0].prompt).toContain("Path: beta.md");
    expect(runAgent.mock.calls[1]?.[0].prompt).toContain("# Beta\nSecond source.");
    expect(onSourceStart).toHaveBeenNthCalledWith(
      1,
      {
        absolutePath: "/repo/docs/plans/alpha.md",
        relativePath: "alpha.md",
        title: "Alpha"
      },
      1,
      2
    );
    expect(onSourceStart).toHaveBeenNthCalledWith(
      2,
      {
        absolutePath: "/repo/docs/plans/beta.md",
        relativePath: "beta.md",
        title: "Beta"
      },
      2,
      2
    );
    expect(onSourceComplete).toHaveBeenNthCalledWith(
      1,
      {
        absolutePath: "/repo/docs/plans/alpha.md",
        relativePath: "alpha.md",
        title: "Alpha"
      },
      1,
      2,
      { stdout: "alpha", stderr: "", exitCode: 0 }
    );
    expect(onSourceComplete).toHaveBeenNthCalledWith(
      2,
      {
        absolutePath: "/repo/docs/plans/beta.md",
        relativePath: "beta.md",
        title: "Beta"
      },
      2,
      2,
      { stdout: "beta", stderr: "", exitCode: 0 }
    );
  });

  it("stops on the first failed source", async () => {
    const fs = await createFs({
      "/repo/.poe-code/.keep": "",
      "/repo/docs/plans/alpha.md": "# Alpha\nFirst source.\n",
      "/repo/docs/plans/beta.md": "# Beta\nSecond source.\n"
    });

    const runAgent = vi
      .fn()
      .mockResolvedValueOnce({ stdout: "alpha", stderr: "", exitCode: 0 })
      .mockResolvedValueOnce({ stdout: "beta", stderr: "boom", exitCode: 1 });

    const result = await runPipelineInit({
      fs,
      agent: "codex",
      cwd,
      homeDir,
      sources: [
        {
          absolutePath: "/repo/docs/plans/alpha.md",
          relativePath: "alpha.md",
          title: "Alpha"
        },
        {
          absolutePath: "/repo/docs/plans/beta.md",
          relativePath: "beta.md",
          title: "Beta"
        }
      ],
      assumeYes: true,
      runAgent
    });

    expect(result).toEqual({
      stopReason: "failed",
      sourcesProcessed: 1,
      failedSource: "beta.md"
    });
    expect(runAgent).toHaveBeenCalledTimes(2);
  });

  it("returns failed when the agent runner throws for a source", async () => {
    const fs = await createFs({
      "/repo/.poe-code/.keep": "",
      "/repo/docs/plans/alpha.md": "# Alpha\nFirst source.\n",
      "/repo/docs/plans/beta.md": "# Beta\nSecond source.\n"
    });

    const runAgent = vi
      .fn()
      .mockResolvedValueOnce({ stdout: "alpha", stderr: "", exitCode: 0 })
      .mockRejectedValueOnce(new Error("spawn failed"));

    const result = await runPipelineInit({
      fs,
      agent: "codex",
      cwd,
      homeDir,
      sources: [
        {
          absolutePath: "/repo/docs/plans/alpha.md",
          relativePath: "alpha.md",
          title: "Alpha"
        },
        {
          absolutePath: "/repo/docs/plans/beta.md",
          relativePath: "beta.md",
          title: "Beta"
        }
      ],
      assumeYes: true,
      runAgent
    });

    expect(result).toEqual({
      stopReason: "failed",
      sourcesProcessed: 1,
      failedSource: "beta.md"
    });
    expect(runAgent).toHaveBeenCalledTimes(2);
  });

  it("returns cancelled before starting when already aborted", async () => {
    const fs = await createFs({
      "/repo/.poe-code/.keep": "",
      "/repo/docs/plans/alpha.md": "# Alpha\nFirst source.\n"
    });

    const controller = new AbortController();
    controller.abort();
    const runAgent = vi.fn();
    const onSourceStart = vi.fn();

    const result = await runPipelineInit({
      fs,
      agent: "codex",
      cwd,
      homeDir,
      sources: [
        {
          absolutePath: "/repo/docs/plans/alpha.md",
          relativePath: "alpha.md",
          title: "Alpha"
        }
      ],
      assumeYes: true,
      runAgent,
      signal: controller.signal,
      onSourceStart
    });

    expect(result).toEqual({
      stopReason: "cancelled",
      sourcesProcessed: 0
    });
    expect(runAgent).not.toHaveBeenCalled();
    expect(onSourceStart).not.toHaveBeenCalled();
  });

  it("returns cancelled when aborted between sources", async () => {
    const fs = await createFs({
      "/repo/.poe-code/.keep": "",
      "/repo/docs/plans/alpha.md": "# Alpha\nFirst source.\n",
      "/repo/docs/plans/beta.md": "# Beta\nSecond source.\n"
    });

    const controller = new AbortController();
    const runAgent = vi.fn().mockResolvedValue({ stdout: "alpha", stderr: "", exitCode: 0 });
    const onSourceComplete = vi.fn(() => {
      controller.abort();
    });

    const result = await runPipelineInit({
      fs,
      agent: "codex",
      cwd,
      homeDir,
      sources: [
        {
          absolutePath: "/repo/docs/plans/alpha.md",
          relativePath: "alpha.md",
          title: "Alpha"
        },
        {
          absolutePath: "/repo/docs/plans/beta.md",
          relativePath: "beta.md",
          title: "Beta"
        }
      ],
      assumeYes: true,
      runAgent,
      signal: controller.signal,
      onSourceComplete
    });

    expect(result).toEqual({
      stopReason: "cancelled",
      sourcesProcessed: 1
    });
    expect(runAgent).toHaveBeenCalledTimes(1);
  });

  it("returns cancelled when the final source aborts while resolving", async () => {
    const fs = await createFs({
      "/repo/.poe-code/.keep": "",
      "/repo/docs/plans/alpha.md": "# Alpha\nFirst source.\n"
    });

    const controller = new AbortController();
    const runAgent = vi.fn(async () => {
      controller.abort();
      return { stdout: "alpha", stderr: "", exitCode: 0 };
    });

    const result = await runPipelineInit({
      fs,
      agent: "codex",
      cwd,
      homeDir,
      sources: [
        {
          absolutePath: "/repo/docs/plans/alpha.md",
          relativePath: "alpha.md",
          title: "Alpha"
        }
      ],
      assumeYes: true,
      runAgent,
      signal: controller.signal
    });

    expect(result).toEqual({
      stopReason: "cancelled",
      sourcesProcessed: 0
    });
    expect(runAgent).toHaveBeenCalledTimes(1);
  });
});

for (const borrowed of [false, true]) it(`pipeline init keeps storage alive through execution, borrowed=${borrowed}`, async () => {
  const fs = await createFs({ "/repo/source.md": "# Native source" });
  const destroy = vi.spyOn(fs, "destroy"); openNativeFs.mockReset().mockResolvedValue(fs);
  const result = await runPipelineInit({
    ...(borrowed ? { fs } : {}), agent: "codex", cwd, homeDir, assumeYes: true,
    sources: [{ absolutePath: "/repo/source.md", relativePath: "source.md", title: "Native source" }],
    runAgent: async input => {
      expect(destroy).not.toHaveBeenCalled();
      await expect(fs.getattr(fs.root)).resolves.toMatchObject({ type: "directory" });
      expect(input.prompt).toContain("# Native source");
      return { exitCode: 0, stdout: "", stderr: "" };
    }
  });
  expect(result).toEqual({ stopReason: "done", sourcesProcessed: 1 });
  expect(destroy).toHaveBeenCalledTimes(borrowed ? 0 : 1);
  expect(openNativeFs).toHaveBeenCalledTimes(borrowed ? 0 : 1);
});

for (const outcome of ["failed", "cancelled", "done"] as const) it(`owned storage cleanup preserves pipeline ${outcome} outcome`, async () => {
  const fs = await createFs({ "/repo/source.md": "# Source" });
  const cleanupFailure = new Error("storage cleanup failed");
  const destroy = fs.destroy.bind(fs);
  vi.spyOn(fs, "destroy").mockImplementationOnce(async () => { await destroy(); throw cleanupFailure; });
  openNativeFs.mockResolvedValue(fs);
  const controller = new AbortController();
  const operation = runPipelineInit({
    agent: "codex", cwd, homeDir, assumeYes: true, signal: controller.signal,
    sources: [{ absolutePath: "/repo/source.md", relativePath: "source.md", title: "Source" }],
    runAgent: async () => {
      if (outcome === "cancelled") controller.abort();
      return { exitCode: outcome === "failed" ? 1 : 0, stdout: "", stderr: "" };
    }
  });
  if (outcome === "done") await expect(operation).rejects.toBe(cleanupFailure);
  else await expect(operation).resolves.toEqual({ stopReason: outcome, sourcesProcessed: 0, ...(outcome === "failed" ? { failedSource: "source.md" } : {}) });
});
