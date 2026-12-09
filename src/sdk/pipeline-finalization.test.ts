import { mkdirFusePath, writeFuseFile, readFuseFile, statFusePath, removeFusePath } from "@poe-code/safe-fs/runtime-core";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { createFs } from "../../packages/memory/testing/filesystem.js";
import { snapshot } from "../cli/commands/testing/filesystem.js";
import { entryPath } from "../../packages/task-list/src/backends/test-helpers.js";
import { parse, stringify } from "yaml";
import { describe, expect, it, vi } from "vitest";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { runPipeline, type AgentRunInput, type PipelineRunOptions } from "./pipeline.js";

// Finalization exercises plan state and serialization, not the host terminal.
vi.mock("@poe-code/terminal-name", () => ({ setTerminalTabName: vi.fn(async () => {}) }));

const planPath = "/repo/custom/plan.md";
const archivePath = "/repo/custom/archive/plan.md";
const otherPath = "/repo/docs/plans/plan.md";
const otherContent = "Unrelated unfinished plan must remain unchanged.\n";
const body = "\n# Finalization fixture\n\nKeep this requirement.\n";
const runLock = path.join(
  tmpdir(),
  "poe-code-pipeline",
  `${createHash("sha256").update(planPath).digest("hex")}.lock`
);
type TestFs = FuseFileSystem;
type Metadata = {
  finalization?: string;
  state?: string;
  tasks: Array<{
    id: string;
    title: string;
    prompt: string;
    status: string | Record<string, string>;
  }>;
};

function task(id: string, status: string | Record<string, string> = "open") {
  return { id, title: id, prompt: id, status };
}

function document(overrides: Record<string, unknown> = {}) {
  return `---\n${stringify({ kind: "pipeline", version: 1, setup: { prompt: "setup" }, teardown: { prompt: "teardown" }, tasks: [task("work")], ...overrides })}---${body}`;
}

function runner() {
  return vi.fn(async (input: AgentRunInput) => ({ stdout: input.prompt, stderr: "", exitCode: 0 }));
}

async function fixture(overrides: Record<string, unknown> = {}) {
  const fs = await createFs({ [planPath]: document(overrides), [otherPath]: otherContent });
  const runAgent = runner();
  const options: PipelineRunOptions = {
    agent: "fixture-agent",
    cwd: "/repo",
    homeDir: "/home/fixture",
    plan: planPath,
    logDir: "/logs",
    archive: false,
    fs,
    runAgent
  };
  return { fs, runAgent, options };
}

async function restart(
  setup: Awaited<ReturnType<typeof fixture>>,
  overrides: Partial<PipelineRunOptions> = {}
) {
  const fs = await createFs(await snapshot("/", setup.fs));
  const runAgent = runner();
  return {
    fs,
    runAgent,
    options: {
      ...setup.options,
      signal: undefined,
      fs,
      runAgent,
      ...overrides
    }
  };
}

async function metadata(fs: TestFs, file = planPath): Promise<Metadata> {
  const content = String(await readFuseFile(fs, file).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)));
  return parse(content.slice(4, content.indexOf("\n---", 4))) as Metadata;
}

async function edit(fs: TestFs, change: (data: Metadata) => void, appended = "") {
  const content = String(await readFuseFile(fs, planPath).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)));
  const end = content.indexOf("\n---", 4);
  const data = parse(content.slice(4, end)) as Metadata;
  change(data);
  await writeFuseFile(fs, planPath, new TextEncoder().encode(`---\n${stringify(data)}---${content.slice(end + 4)}${appended}`));
}

async function assertArchived(fs: TestFs) {
  await expect(statFusePath(fs, planPath)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await metadata(fs, archivePath)).toMatchObject({
    state: "archived",
    finalization: "completed"
  });
  expect(await readFuseFile(fs, archivePath).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).toContain(body.trim());
  expect(await readFuseFile(fs, otherPath).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).toBe(otherContent);
  await expect(statFusePath(fs, runLock)).rejects.toMatchObject({ code: "ENOENT" });
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("Pipeline finalization recovery", () => {
  it.each(["failed", "thrown", "cancelled", "abort-error"] as const)(
    "resumes %s teardown without repeating setup or task work",
    async (failureKind) => {
      const setup = await fixture();
      const controller = new AbortController();
      const failure = new Error("Teardown fixture failure");
      setup.runAgent.mockImplementation(async (input) => {
        if (input.prompt !== "teardown") return { stdout: "", stderr: "", exitCode: 0 };
        if (failureKind === "thrown") throw failure;
        if (failureKind === "abort-error")
          throw Object.assign(new Error("Cancelled"), { name: "AbortError" });
        if (failureKind === "cancelled") controller.abort();
        return {
          stdout: "",
          stderr: "Verification failed",
          exitCode: failureKind === "failed" ? 1 : 0
        };
      });
      const first = runPipeline({ ...setup.options, signal: controller.signal });
      if (failureKind === "thrown") await expect(first).rejects.toBe(failure);
      else
        await expect(first).resolves.toMatchObject({
          stopReason: failureKind === "failed" ? "failed" : "cancelled",
          runsCompleted: 1
        });
      const pending = await metadata(setup.fs);
      expect(pending.tasks[0].status).toBe("done");
      const retry = await restart(setup, { archive: true });
      await expect(runPipeline(retry.options)).resolves.toMatchObject({
        stopReason: "completed",
        runsCompleted: 0
      });
      expect(pending.finalization).toBe("pending");
      expect(retry.runAgent.mock.calls.map(([input]) => input.prompt)).toEqual(["teardown"]);
      await assertArchived(retry.fs);
    }
  );

  it.each([1, 2])("finalizes when %s task executions exactly exhaust the budget", async (count) => {
    const tasks = Array.from({ length: count }, (_, index) => task(`work-${index}`));
    const setup = await fixture({ setup: null, tasks });
    const result = await runPipeline({ ...setup.options, archive: true, maxRuns: count });
    expect(result).toMatchObject({ stopReason: "completed", runsCompleted: count });
    expect(setup.runAgent.mock.calls.map(([input]) => input.prompt)).toEqual([
      ...tasks.map((current) => current.prompt),
      "teardown"
    ]);
    await assertArchived(setup.fs);
  });

  it("does not grant another task execution when unfinished work remains at the budget", async () => {
    const setup = await fixture({ setup: null, tasks: [task("first"), task("second")] });
    await expect(runPipeline({ ...setup.options, maxRuns: 1 })).resolves.toMatchObject({
      stopReason: "max_runs",
      runsCompleted: 1
    });
    expect(setup.runAgent.mock.calls.map(([input]) => input.prompt)).toEqual(["first"]);
    expect(await metadata(setup.fs)).toMatchObject({
      finalization: "pending",
      tasks: [{ status: "done" }, { status: "open" }]
    });
    const retry = await restart(setup);
    await expect(runPipeline(retry.options)).resolves.toMatchObject({
      stopReason: "completed",
      runsCompleted: 1
    });
    expect(retry.runAgent.mock.calls.map(([input]) => input.prompt)).toEqual([
      "second",
      "teardown"
    ]);
  });

  it("finalizes when the last step exactly reaches the task-execution budget", async () => {
    const setup = await fixture({
      setup: null,
      steps: { implement: { prompt: "implement" }, verify: { prompt: "verify" } },
      tasks: [task("work", { implement: "open", verify: "open" })]
    });
    await expect(
      runPipeline({ ...setup.options, archive: true, maxRuns: 2 })
    ).resolves.toMatchObject({ stopReason: "completed", runsCompleted: 2 });
    expect(setup.runAgent.mock.calls.map(([input]) => input.prompt)).toEqual([
      "implement",
      "verify",
      "teardown"
    ]);
    expect((await metadata(setup.fs, archivePath)).tasks[0].status).toEqual({
      implement: "done",
      verify: "done"
    });
    await assertArchived(setup.fs);
  });

  it.each(["pending", "teardown_completed"])(
    "resumes tracked %s finalization with a zero task budget",
    async (finalization) => {
      const setup = await fixture({ tasks: [task("work", "done")], finalization });
      await expect(runPipeline({ ...setup.options, maxRuns: 0 })).resolves.toMatchObject({
        stopReason: "completed",
        runsCompleted: 0
      });
      expect(setup.runAgent.mock.calls.map(([input]) => input.prompt)).toEqual(
        finalization === "pending" ? ["teardown"] : []
      );
      expect((await metadata(setup.fs)).finalization).toBe("completed");
    }
  );

  it("does not rerun acknowledged no-archive completion even if a later caller enables archiving", async () => {
    const setup = await fixture();
    await expect(runPipeline(setup.options)).resolves.toMatchObject({ stopReason: "completed" });
    const completed = await metadata(setup.fs);
    const retry = await restart(setup, { archive: true });
    await expect(runPipeline(retry.options)).resolves.toMatchObject({
      stopReason: "nothing_to_run"
    });
    expect(retry.runAgent).not.toHaveBeenCalled();
    expect(completed.finalization).toBe("completed");
    await expect(statFusePath(retry.fs, planPath)).resolves.toBeDefined();
    await expect(statFusePath(retry.fs, archivePath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("preserves the no-op contract for untracked already-complete plans", async () => {
    const setup = await fixture({ tasks: [task("work", "done")] });
    const original = await readFuseFile(setup.fs, planPath).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes));
    await expect(runPipeline({ ...setup.options, archive: true })).resolves.toMatchObject({
      stopReason: "nothing_to_run",
      runsCompleted: 0
    });
    expect(setup.runAgent).not.toHaveBeenCalled();
    expect(await readFuseFile(setup.fs, planPath).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).toBe(original);
  });

  it.each(["collision", "unlink"] as const)(
    "retries a failed archive (%s) without repeating acknowledged teardown",
    async (failureKind) => {
      const setup = await fixture();
      const failure = Object.assign(new Error("Archive source unavailable"), { code: "EIO" });
      const prior = document({ tasks: [task("old", "done")] });
      if (failureKind === "collision") {
        await mkdirFusePath(setup.fs, path.dirname(archivePath), { recursive: true });
        await writeFuseFile(setup.fs, archivePath, new TextEncoder().encode(prior));
      }
      const fs: FuseFileSystem = {
        ...setup.options.fs!,
        async unlink(parent, name, options) {
          if (failureKind === "unlink" && (await entryPath(setup.fs, parent, name)) === planPath)
            throw failure;
          await setup.fs.unlink!(parent, name, options);
        }
      };
      const first = runPipeline({ ...setup.options, fs, archive: true });
      if (failureKind === "collision")
        await expect(first).rejects.toMatchObject({ name: "TaskAlreadyExistsError" });
      else await expect(first).rejects.toBe(failure);
      const ready = await metadata(setup.fs);
      expect(setup.runAgent.mock.calls.map(([input]) => input.prompt)).toEqual([
        "setup",
        "work",
        "teardown"
      ]);
      if (failureKind === "collision") {
        expect(await readFuseFile(setup.fs, archivePath).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).toBe(prior);
        await removeFusePath(setup.fs, archivePath);
      } else await expect(statFusePath(setup.fs, archivePath)).rejects.toMatchObject({ code: "ENOENT" });
      const retry = await restart(setup, { archive: true });
      await expect(runPipeline(retry.options)).resolves.toMatchObject({
        stopReason: "completed",
        runsCompleted: 0
      });
      expect(ready.finalization).toBe("teardown_completed");
      expect(retry.runAgent).not.toHaveBeenCalled();
      await assertArchived(retry.fs);
    }
  );

  it.each(["teardown_completed", "completed"])(
    "recovers when persisting %s fails",
    async (stage) => {
      const setup = await fixture();
      const failure = Object.assign(new Error("Progress write failed"), { code: "EIO" });
      const fs: FuseFileSystem = {
        ...setup.options.fs!,
        async write(ino, handle, offset, bytes, options) {
          if (new TextDecoder().decode(bytes).includes(`finalization: ${stage}`)) throw failure;
          return setup.fs.write!(ino, handle, offset, bytes, options);
        }
      };
      await expect(runPipeline({ ...setup.options, fs })).rejects.toBe(failure);
      expect((await metadata(setup.fs)).finalization).toBe(
        stage === "teardown_completed" ? "pending" : "teardown_completed"
      );
      const retry = await restart(setup);
      await expect(runPipeline(retry.options)).resolves.toMatchObject({
        stopReason: "completed",
        runsCompleted: 0
      });
      expect(retry.runAgent.mock.calls.map(([input]) => input.prompt)).toEqual(
        stage === "teardown_completed" ? ["teardown"] : []
      );
      expect((await metadata(retry.fs)).finalization).toBe("completed");
    }
  );

  it("does not archive new work added during teardown or exceed the task budget", async () => {
    const setup = await fixture({ setup: null });
    setup.runAgent.mockImplementation(async (input) => {
      if (input.prompt === "teardown")
        await edit(
          setup.fs,
          (data) => {
            data.tasks.push(task("later"));
          },
          "\nA new requirement.\n"
        );
      return { stdout: "", stderr: "", exitCode: 0 };
    });
    await expect(
      runPipeline({ ...setup.options, archive: true, maxRuns: 1 })
    ).resolves.toMatchObject({ stopReason: "max_runs", runsCompleted: 1 });
    expect(setup.runAgent.mock.calls.map(([input]) => input.prompt)).toEqual(["work", "teardown"]);
    expect(await metadata(setup.fs)).toMatchObject({
      finalization: "pending",
      tasks: [{ status: "done" }, { status: "open" }]
    });
    await expect(statFusePath(setup.fs, archivePath)).rejects.toMatchObject({ code: "ENOENT" });
    const retry = await restart(setup, { archive: true });
    await expect(runPipeline(retry.options)).resolves.toMatchObject({
      stopReason: "completed",
      runsCompleted: 1
    });
    expect(retry.runAgent.mock.calls.map(([input]) => input.prompt)).toEqual(["later", "teardown"]);
    expect(await readFuseFile(retry.fs, archivePath).then(bytes => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))).toContain("A new requirement.");
    await assertArchived(retry.fs);
  });

  it("does not confuse a completed task filter with completion of the whole plan", async () => {
    const setup = await fixture({ setup: null, tasks: [task("first"), task("second")] });
    await expect(
      runPipeline({ ...setup.options, task: "first", archive: true })
    ).resolves.toMatchObject({ stopReason: "completed", runsCompleted: 1 });
    expect(setup.runAgent.mock.calls.map(([input]) => input.prompt)).toEqual(["first"]);
    expect(await metadata(setup.fs)).toMatchObject({
      finalization: "pending",
      tasks: [{ status: "done" }, { status: "open" }]
    });
    const filtered = await restart(setup, { task: "first", archive: true });
    await expect(runPipeline(filtered.options)).resolves.toMatchObject({
      stopReason: "nothing_to_run"
    });
    expect(filtered.runAgent).not.toHaveBeenCalled();
    const remaining = await restart(setup, { archive: true });
    await expect(runPipeline(remaining.options)).resolves.toMatchObject({
      stopReason: "completed",
      runsCompleted: 1
    });
    expect(remaining.runAgent.mock.calls.map(([input]) => input.prompt)).toEqual([
      "second",
      "teardown"
    ]);
    await assertArchived(remaining.fs);
  });

  it("resets finalization acknowledgement when completed work is reopened", async () => {
    const setup = await fixture({ setup: null });
    await runPipeline(setup.options);
    expect((await metadata(setup.fs)).finalization).toBe("completed");
    await edit(setup.fs, (data) => {
      data.tasks[0].status = "open";
    });
    const retry = await restart(setup);
    await expect(runPipeline(retry.options)).resolves.toMatchObject({
      stopReason: "completed",
      runsCompleted: 1
    });
    expect(retry.runAgent.mock.calls.map(([input]) => input.prompt)).toEqual(["work", "teardown"]);
    expect((await metadata(retry.fs)).finalization).toBe("completed");
  });

  it("serializes concurrent finalization-only retries", async () => {
    const setup = await fixture({ tasks: [task("work", "done")], finalization: "pending" });
    const entered = deferred();
    const release = deferred();
    const firstRunner = vi.fn(async () => {
      entered.resolve();
      await release.promise;
      return { stdout: "", stderr: "", exitCode: 0 };
    });
    const secondRunner = runner();
    const first = runPipeline({ ...setup.options, runAgent: firstRunner });
    let second: ReturnType<typeof runPipeline> | undefined;
    try {
      await Promise.race([
        entered.promise,
        first.then(() => {
          throw new Error("First retry ended before teardown");
        })
      ]);
      second = runPipeline({ ...setup.options, runAgent: secondRunner });
      await new Promise(setImmediate);
      expect(secondRunner).not.toHaveBeenCalled();
      release.resolve();
      await expect(first).resolves.toMatchObject({ stopReason: "completed", runsCompleted: 0 });
      await expect(second).resolves.toMatchObject({
        stopReason: "nothing_to_run",
        runsCompleted: 0
      });
      expect(firstRunner).toHaveBeenCalledTimes(1);
      expect(secondRunner).not.toHaveBeenCalled();
      expect((await metadata(setup.fs)).finalization).toBe("completed");
    } finally {
      release.resolve();
      await Promise.allSettled([first, ...(second ? [second] : [])]);
    }
  });

  it("archives at the exact task budget without inventing a disabled teardown", async () => {
    const setup = await fixture({ setup: null, teardown: null });
    await expect(
      runPipeline({ ...setup.options, archive: true, maxRuns: 1 })
    ).resolves.toMatchObject({ stopReason: "completed", runsCompleted: 1 });
    expect(setup.runAgent.mock.calls.map(([input]) => input.prompt)).toEqual(["work"]);
    await assertArchived(setup.fs);
  });
});
