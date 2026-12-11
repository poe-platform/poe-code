import { setImmediate } from "node:timers/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { spawn, spawnInteractive, spawnStreaming } from "../dist/index.js";
import { resolveSpawnExecution } from "../dist/runtime.js";
import { runPoeCommand } from "../dist/harness/run-poe-command.js";
import { bridgeResourcesForRun, cleanupResourcesForRun } from "../dist/resources.js";

vi.mock("../dist/runtime.js", () => ({ resolveSpawnExecution: vi.fn() }));
vi.mock("../dist/harness/run-poe-command.js", () => ({ runPoeCommand: vi.fn() }));
vi.mock("../dist/resources.js", () => ({
  bridgeResourcesForRun: vi.fn(() => ({ skills: {} })),
  cleanupResourcesForRun: vi.fn()
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(runPoeCommand).mockResolvedValue({ kind: "sync", exitCode: 0 });
});

describe.each(["spawn", "spawnInteractive", "spawnStreaming"] as const)(
  "%s runtime resolution",
  (mode) => {
    function start() {
      const options = { prompt: "test", cwd: "/work" };
      if (mode === "spawnStreaming") return spawnStreaming({ agentId: "codex", ...options });
      return {
        done: mode === "spawn" ? spawn("codex", options) : spawnInteractive("codex", options)
      };
    }

    it("waits for runtime configuration before starting a process", async () => {
      const pending = Promise.withResolvers();
      vi.mocked(resolveSpawnExecution).mockReturnValueOnce(pending.promise);
      const handle = start();
      const settled = vi.fn();
      const observed = handle.done.then(settled, settled);
      await setImmediate();
      try {
        expect(resolveSpawnExecution).toHaveBeenCalledOnce();
        expect(runPoeCommand).not.toHaveBeenCalled();
        expect(settled).not.toHaveBeenCalled();
      } finally {
        pending.resolve({ factory: {}, openSpec: {}, state: {}, detach: false });
        await observed;
      }
      await expect(handle.done).resolves.toMatchObject({ exitCode: 0 });
      expect(runPoeCommand).toHaveBeenCalledExactlyOnceWith({
        factory: {},
        openSpec: {},
        state: {},
        detach: false,
        signal: undefined
      });
      expect(cleanupResourcesForRun).toHaveBeenCalledExactlyOnceWith(
        vi.mocked(bridgeResourcesForRun).mock.results[0].value
      );
      if ("events" in handle) {
        expect(await Array.fromAsync(handle.events)).toEqual([]);
      }
    });

    it("propagates resolution failure and settles resources without starting a process", async () => {
      const pending = Promise.withResolvers();
      vi.mocked(resolveSpawnExecution).mockReturnValueOnce(pending.promise);
      const failure = new Error("runtime configuration unavailable");
      const handle = start();
      const rejected = expect(handle.done).rejects.toBe(failure);
      const events = "events" in handle ? Array.fromAsync(handle.events) : undefined;
      pending.reject(failure);
      await rejected;
      expect(runPoeCommand).not.toHaveBeenCalled();
      if (mode === "spawnInteractive") {
        expect(bridgeResourcesForRun).not.toHaveBeenCalled();
        expect(cleanupResourcesForRun).not.toHaveBeenCalled();
      } else {
        expect(cleanupResourcesForRun).toHaveBeenCalledExactlyOnceWith(
          vi.mocked(bridgeResourcesForRun).mock.results[0].value
        );
      }
      if (events) expect(await events).toEqual([]);
    });
  }
);
