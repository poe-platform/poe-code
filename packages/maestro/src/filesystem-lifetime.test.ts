import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { vol } from "memfs";
import { createMockTaskList } from "./__test_utils__/index.js";
import { runMaestro, runMaestroTick } from "./index.js";

const host = vi.hoisted(() => ({ open: vi.fn(), startup: vi.fn(), tick: vi.fn() }));
vi.mock("./runtime/loop.js", () => ({ tick: host.tick }));
vi.mock("@poe-code/task-list", async (original) => ({
  ...(await original<typeof import("@poe-code/task-list")>()),
  openTaskList: host.open
}));
vi.mock("node:fs/promises", async () => {
  const { fs } = await import("memfs");
  return { ...fs.promises, default: fs.promises };
});
vi.mock("./workspace/manager.js", () => ({
  startupTerminalCleanup: host.startup,
  removeWorkspace: vi.fn(),
  ensureWorkspace: vi.fn()
}));

const workflowPath = "/repo/WORKFLOW.md";
beforeEach(() => {
  host.open.mockReset();
  host.startup.mockReset();
  host.tick.mockReset();
  vol.fromJSON({
    [workflowPath]: [
      "---",
      "tasks:",
      "  type: yaml-file",
      "  path: tasks.yaml",
      "states:",
      "  planned:",
      "    prompt: Work.",
      "  done:",
      "    terminal: true",
      "agent:",
      "  list: tasks",
      "---",
      "Work on {{ task.name }}."
    ].join("\n")
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it.each([false, true])("closes only an owned task list on stop (borrowed=%s)", async (borrowed) => {
  const close = vi.fn(async () => {});
  const taskList = { ...createMockTaskList({ lists: ["tasks"] }), close };
  host.open.mockResolvedValue(taskList);
  const stop = await runMaestro({ workflowPath, ...(borrowed ? { taskList } : {}) });
  expect(close).not.toHaveBeenCalled();
  await stop();
  await stop();
  expect(close).toHaveBeenCalledTimes(borrowed ? 0 : 1);
});

it("retires an owned task list when startup fails without replacing the error", async () => {
  const failure = new Error("startup denied");
  const close = vi.fn().mockRejectedValue(new Error("close denied"));
  host.open.mockResolvedValue({ ...createMockTaskList({ lists: ["tasks"] }), close });
  host.startup.mockRejectedValue(failure);
  await expect(runMaestro({ workflowPath })).rejects.toBe(failure);
  expect(close).toHaveBeenCalledOnce();
});

it.each([false, true])("retires an owned validation task list (failure=%s)", async (fail) => {
  const failure = new Error("candidate read failed");
  const close = vi.fn(async () => {});
  const taskList = { ...createMockTaskList({ lists: ["tasks"] }), close };
  if (fail)
    taskList.allTasks = async () => {
      throw failure;
    };
  host.open.mockResolvedValue(taskList);
  if (fail) await expect(runMaestro({ workflowPath, dryRun: true })).rejects.toBe(failure);
  else await runMaestro({ workflowPath, dryRun: true });
  expect(close).toHaveBeenCalledOnce();
});

it("closes the tick task list when task advancement fails", async () => {
  const failure = new Error("task missing");
  const close = vi.fn().mockRejectedValue(new Error("close denied"));
  const taskList = { ...createMockTaskList({ lists: ["tasks"] }), close };
  taskList.list = () => {
    throw failure;
  };
  await expect(
    runMaestroTick({
      configPath: workflowPath,
      task: "one",
      transition: "*:queued",
      openTaskList: async () => taskList
    })
  ).rejects.toBe(failure);
  expect(close).toHaveBeenCalledOnce();
});

it("keeps owned storage alive for a worker that outlives the stop budget", async () => {
  vi.useFakeTimers();
  const close = vi.fn(async () => {});
  host.open.mockResolvedValue({ ...createMockTaskList({ lists: ["tasks"] }), close });
  let finishWorker!: () => void;
  const worker = new Promise<void>((resolve) => {
    finishWorker = resolve;
  });
  host.tick.mockImplementation(async (_state, deps) => {
    deps.trackWorker({ taskId: "one", controller: new AbortController(), promise: worker });
  });
  const stop = await runMaestro({ workflowPath, pollIntervalMs: 10 });
  await vi.advanceTimersByTimeAsync(10);
  const stopped = stop();
  await vi.advanceTimersByTimeAsync(10_000);
  await stopped;
  expect(close).not.toHaveBeenCalled();
  finishWorker();
  await vi.advanceTimersByTimeAsync(0);
  expect(close).toHaveBeenCalledOnce();
});

it("reports storage close failures after the stop budget expires", async () => {
  vi.useFakeTimers();
  const close = vi.fn().mockRejectedValue(new Error("close denied"));
  const warn = vi.fn();
  host.open.mockResolvedValue({ ...createMockTaskList({ lists: ["tasks"] }), close });
  let finishWorker!: () => void;
  const worker = new Promise<void>(resolve => { finishWorker = resolve; });
  host.tick.mockImplementation(async (_state, deps) => {
    deps.trackWorker({ taskId: "one", controller: new AbortController(), promise: worker });
  });
  const stop = await runMaestro({ workflowPath, pollIntervalMs: 10, logger: { warn } });
  await vi.advanceTimersByTimeAsync(10);
  const stopped = stop();
  await vi.advanceTimersByTimeAsync(10_000);
  await stopped;
  finishWorker();
  await vi.advanceTimersByTimeAsync(0);
  expect(warn).toHaveBeenCalledWith("maestro task storage close failed", { error: "close denied" });
});
