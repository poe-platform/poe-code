import { writeFuseFile, readFuseFile, readFuseDirectory, statFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { createFs } from "../../packages/memory/testing/filesystem.js";
import { snapshot } from "../cli/commands/testing/filesystem.js";
import { entryPath } from "../../packages/task-list/src/backends/test-helpers.js";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { parse } from "yaml";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writeTaskStatus } from "@poe-code/pipeline";
import { runPipeline, type PipelineRunOptions } from "./pipeline.js";

const planPath = "/repo/docs/plans/plan.md";
const runLock = path.join(
  tmpdir(),
  "poe-code-pipeline",
  `${createHash("sha256").update(planPath).digest("hex")}.lock`
);

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function document(phases = false) {
  return [
    "---",
    "kind: pipeline",
    "version: 1",
    ...(phases ? ["setup:", "  prompt: setup", "teardown:", "  prompt: teardown"] : []),
    "tasks:",
    "  - id: first",
    "    title: First",
    "    prompt: first",
    "    status: open",
    "  - id: second",
    "    title: Second",
    "    prompt: second",
    "    status: open",
    "---",
    "",
    "Keep this plan body."
  ].join("\n");
}

async function fixture(phases = false) {
  const fs = await createFs({
    [planPath]: document(phases),
    "/repo/keep.txt": "unchanged",
    [path.dirname(runLock)]: null
  });
  const options = {
    agent: "fixture-agent",
    cwd: "/repo",
    homeDir: "/home/fixture",
    plan: planPath,
    logDir: "/logs",
    archive: false,
    maxRuns: 1,
    fs
  };
  async function statuses() {
    const content = (await readFuseFile(fs, planPath).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))) as string;
    const plan = parse(content.slice(4, content.indexOf("\n---", 4))) as {
      tasks: Array<{ id: string; status: string }>;
    };
    return Object.fromEntries(plan.tasks.map((task) => [task.id, task.status]));
  }
  async function assertReleased() {
    expect(
      (await readFuseDirectory(fs, "/repo/docs/plans").then(entries => entries.map(entry => new TextDecoder().decode(entry.name)))).filter(
        (file) => String(file).endsWith(".lock") || String(file).endsWith(".tmp")
      )
    ).toEqual([]);
    expect(await readFuseDirectory(fs, path.dirname(runLock)).then(entries => entries.map(entry => new TextDecoder().decode(entry.name)))).toEqual([]);
    expect(await readFuseFile(fs, "/repo/keep.txt").then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).toBe("unchanged");
  }
  return { fs, options, statuses, assertReleased };
}

function success() {
  return { stdout: "", stderr: "", exitCode: 0 };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const runCases = [
  {
    name: "next open tasks",
    first: {},
    second: {},
    prompts: ["first", "second"],
    statuses: { first: "done", second: "done" }
  },
  {
    name: "different explicit tasks",
    first: { task: "first" },
    second: { task: "second" },
    prompts: ["first", "second"],
    statuses: { first: "done", second: "done" }
  },
  {
    name: "the same explicit task",
    first: { task: "first" },
    second: { task: "first" },
    prompts: ["first"],
    statuses: { first: "done", second: "open" }
  },
  {
    name: "equivalent relative paths",
    first: {},
    second: { plan: "docs/plans/../plans/plan.md" },
    prompts: ["first", "second"],
    statuses: { first: "done", second: "done" }
  },
  {
    name: "directory aliases",
    first: {},
    second: { plan: "/repo/linked-plans/plan.md" },
    prompts: ["first", "second"],
    statuses: { first: "done", second: "done" }
  },
  {
    name: "setup through teardown",
    phases: true,
    first: { maxRuns: Infinity },
    second: { maxRuns: Infinity },
    prompts: ["setup", "first", "second", "teardown"],
    statuses: { first: "done", second: "done" }
  }
];

describe("SDK pipeline run coordination", () => {
  it.each(runCases)("coordinates $name across filesystem clients", async (scenario) => {
    const setup = await fixture(scenario.phases);
    if (scenario.name === "directory aliases") {
      await symlinkFusePath(setup.fs, "/repo/docs/plans", "/repo/linked-plans");
    }
    const entered = deferred();
    const release = deferred();
    const runAgent = vi.fn(async (_input: { prompt: string }) => {
      if (runAgent.mock.calls.length === 1) {
        entered.resolve();
        await release.promise;
      }
      return success();
    });
    const first = runPipeline({ ...setup.options, ...scenario.first, runAgent });
    let second: ReturnType<typeof runPipeline> | undefined;
    try {
      await entered.promise;
      second = runPipeline({ ...setup.options, ...scenario.second, fs: { ...setup.fs }, runAgent });
      await new Promise(setImmediate);
      expect(runAgent).toHaveBeenCalledTimes(1);
      release.resolve();
      const results = await Promise.all([first, second]);
      expect(
        results.every((result) =>
          ["max_runs", "completed", "nothing_to_run"].includes(result.stopReason)
        )
      ).toBe(true);
      expect(runAgent.mock.calls.map(([input]) => input.prompt)).toEqual(scenario.prompts);
      expect(await setup.statuses()).toEqual(scenario.statuses);
      if (scenario.prompts.length === 1 || scenario.phases)
        expect(results[1]?.stopReason).toBe("nothing_to_run");
      await setup.assertReleased();
    } finally {
      release.resolve();
      await Promise.allSettled([first, second]);
    }
  });

  it("allows different plans to execute at the same time", async () => {
    const setup = await fixture();
    const otherPlan = "/repo/docs/plans/other.md";
    await writeFuseFile(setup.fs, otherPlan, new TextEncoder().encode(document()));
    const release = deferred();
    const runAgent = vi.fn(async () => {
      await release.promise;
      return success();
    });
    const runs = [planPath, otherPlan].map((plan) =>
      runPipeline({ ...setup.options, plan, runAgent })
    );
    try {
      await vi.waitFor(() => expect(runAgent).toHaveBeenCalledTimes(2));
      release.resolve();
      await expect(Promise.all(runs)).resolves.toHaveLength(2);
      await setup.assertReleased();
    } finally {
      release.resolve();
      await Promise.allSettled(runs);
    }
  });

  it("keeps long-lived execution metadata out of the agent's checkout", async () => {
    const setup = await fixture();
    await expect(
      runPipeline({
        ...setup.options,
        runAgent: async () => {
          expect(await readFuseDirectory(setup.fs, "/repo/docs/plans").then(entries => entries.map(entry => new TextDecoder().decode(entry.name)))).toEqual(["plan.md"]);
          return success();
        }
      })
    ).resolves.toMatchObject({ runsCompleted: 1 });
    await setup.assertReleased();
  });

  it("cancels a queued caller without interrupting the active run", async () => {
    const setup = await fixture();
    const entered = deferred();
    const release = deferred();
    const controller = new AbortController();
    const firstAgent = vi.fn(async () => {
      entered.resolve();
      await release.promise;
      return success();
    });
    const nextAgent = vi.fn(async () => success());
    const first = runPipeline({ ...setup.options, runAgent: firstAgent });
    let second: ReturnType<typeof runPipeline> | undefined;
    try {
      await entered.promise;
      second = runPipeline({
        ...setup.options,
        fs: { ...setup.fs },
        signal: controller.signal,
        runAgent: nextAgent
      });
      void second.catch(() => undefined);
      await new Promise(setImmediate);
      controller.abort();
      await expect(second).resolves.toMatchObject({ stopReason: "cancelled", runsCompleted: 0 });
      expect(nextAgent).not.toHaveBeenCalled();
      await expect(statFusePath(setup.fs, runLock)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await setup.statuses()).toEqual({ first: "open", second: "open" });
      release.resolve();
      await first;
      await expect(runPipeline({ ...setup.options, runAgent: nextAgent })).resolves.toMatchObject({
        runsCompleted: 1
      });
      expect(nextAgent).toHaveBeenCalledTimes(1);
      expect(await setup.statuses()).toEqual({ first: "done", second: "done" });
      await setup.assertReleased();
    } finally {
      controller.abort();
      release.resolve();
      await Promise.allSettled([first, second]);
    }
  });

  it("cancels at the coordination boundary without starting an agent", async () => {
    const setup = await fixture();
    const controller = new AbortController();
    const lookup = setup.fs.lookup.bind(setup.fs);
    setup.fs.lookup = async (parent, name, options) => {
      const entry = await lookup(parent, name, options);
      if (!options?.signal && new TextDecoder().decode(name) === "plan.md") controller.abort();
      return entry;
    };
    const runAgent = vi.fn(async () => success());
    await expect(
      runPipeline({ ...setup.options, signal: controller.signal, runAgent })
    ).resolves.toMatchObject({ stopReason: "cancelled", runsCompleted: 0 });
    expect(runAgent).not.toHaveBeenCalled();
    await setup.assertReleased();
  });

  it("cancels a queued status write without releasing the active writer", async () => {
    const setup = await fixture();
    const entered = deferred();
    const release = deferred();
    const writerFs = {
      ...setup.fs,
      read: async (...args: Parameters<typeof setup.fs.read>) => {
        entered.resolve();
        await release.promise;
        return setup.fs.read(...args);
      }
    };
    const writer = writeTaskStatus({ fs: writerFs, planPath, taskId: "first", status: "open" });
    const controller = new AbortController();
    let operation: ReturnType<typeof runPipeline> | undefined;
    try {
      await entered.promise;
      operation = runPipeline({
        ...setup.options,
        signal: controller.signal,
        runAgent: async () => success()
      });
      void operation.catch(() => undefined);
      await new Promise(setImmediate);
      controller.abort();
      await expect(operation).rejects.toMatchObject({ name: "AbortError" });
      expect(await setup.statuses()).toEqual({ first: "open", second: "open" });
      await expect(statFusePath(setup.fs, runLock)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      controller.abort();
      release.resolve();
      await Promise.allSettled([writer, operation]);
    }
  });

  it.each([
    "agent exception",
    "setup exception",
    "teardown exception",
    "plan callback",
    "task callback",
    "status failure",
    "agent cancellation"
  ])("allows another run after %s", async (scenario) => {
    const setup = await fixture(
      scenario === "setup exception" || scenario === "teardown exception"
    );
    const failure = new Error(scenario);
    if (scenario === "agent cancellation") failure.name = "AbortError";
    const options: PipelineRunOptions = {
      ...setup.options,
      maxRuns: Infinity,
      runAgent: async (input) => {
        if (
          scenario === "agent exception" ||
          scenario === "agent cancellation" ||
          input.prompt === scenario.split(" ")[0]
        )
          throw failure;
        return success();
      },
      ...(scenario === "plan callback"
        ? {
            onPlanResolved: () => {
              throw failure;
            }
          }
        : {}),
      ...(scenario === "task callback"
        ? {
            onTaskComplete: () => {
              throw failure;
            }
          }
        : {})
    };
    if (scenario === "status failure") {
      const rename = setup.fs.rename!.bind(setup.fs);
      let failed = false;
      setup.fs.rename = async (parent, name, destination, newName, options) => {
        if (!failed && (await entryPath(setup.fs, destination, newName)) === planPath) {
          failed = true;
          throw failure;
        }
        await rename(parent, name, destination, newName, options);
      };
    }
    const operation = runPipeline(options);
    if (scenario === "agent cancellation")
      await expect(operation).resolves.toMatchObject({ stopReason: "cancelled" });
    else await expect(operation).rejects.toBe(failure);
    await setup.assertReleased();
    const retry = await runPipeline({
      ...setup.options,
      maxRuns: Infinity,
      runAgent: async () => success()
    });
    expect(["completed", "nothing_to_run"]).toContain(retry.stopReason);
    expect(await setup.statuses()).toEqual({ first: "done", second: "done" });
    await setup.assertReleased();
  });

  it("ignores abandoned disk locks and never creates new ones", async () => {
    const setup = await fixture();
    await writeFuseFile(setup.fs, runLock, new TextEncoder().encode("abandoned run"));
    const statusLock = "/repo/docs/plans/.plan.md.pipeline-status.lock";
    await writeFuseFile(setup.fs, statusLock, new TextEncoder().encode("abandoned status"));
    const create = setup.fs.create!.bind(setup.fs);
    setup.fs.create = async (parent, name, options) => {
      if (new TextDecoder().decode(name).endsWith(".lock"))
        throw new Error("Disk locks are forbidden");
      return create(parent, name, options);
    };
    await expect(
      runPipeline({ ...setup.options, runAgent: async () => success() })
    ).resolves.toMatchObject({ runsCompleted: 1 });
    expect(await setup.statuses()).toEqual({ first: "done", second: "open" });
    expect(await readFuseFile(setup.fs, runLock).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).toBe("abandoned run");
    expect(await readFuseFile(setup.fs, statusLock).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).toBe("abandoned status");
  });

  it("does not start an already-cancelled call", async () => {
    const setup = await fixture();
    const controller = new AbortController();
    controller.abort();
    const before = await snapshot("/", setup.fs);
    const runAgent = vi.fn(async () => success());
    await expect(
      runPipeline({ ...setup.options, signal: controller.signal, runAgent })
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(runAgent).not.toHaveBeenCalled();
    expect(await snapshot("/", setup.fs)).toEqual(before);
  });
});
