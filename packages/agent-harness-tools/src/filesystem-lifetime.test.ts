import { afterEach, expect, it, vi } from "vitest";
import { mkdirFusePath } from "@poe-platform/safe-fs/runtime-core";
import { createMemFs } from "../testing/filesystem.js";
import { streamLogFile } from "./log-stream.js";
import { ensureSafeRunLogDir } from "./run-logs.js";
import { resolvePoeCommandExecution } from "./poe-command-execution.js";
import { registerExecutionEnvFactory } from "./execution-env.js";

const host = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("#harness-tools-filesystem", () => ({ openDefaultFileSystem: host.open }));
afterEach(() => vi.clearAllMocks());

const logs = { homeDir: "/home/user", runner: "test", planPath: "/work/plan.md" };
const command = {
  cwd: "/work",
  env: {},
  argv: ["agent"],
  tool: "test",
  context: { homeDir: "/home/user" }
};
registerExecutionEnvFactory({
  type: "host",
  async open() {
    throw new Error("unused");
  },
  async attach() {
    throw new Error("unused");
  }
});

it.each(["logs", "command"])(
  "closes only its owned native filesystem for %s",
  async (operation) => {
    const fs = await createMemFs();
    const destroy = vi.spyOn(fs, "destroy");
    host.open.mockResolvedValue(fs);
    if (operation === "logs") await ensureSafeRunLogDir(logs);
    else await resolvePoeCommandExecution(command);
    expect(destroy).toHaveBeenCalledOnce();
    const borrowed = await createMemFs();
    const borrowedDestroy = vi.spyOn(borrowed, "destroy");
    if (operation === "logs") await ensureSafeRunLogDir({ ...logs, fs: borrowed });
    else
      await resolvePoeCommandExecution({
        ...command,
        context: { ...command.context, fs: borrowed }
      });
    expect(borrowedDestroy).not.toHaveBeenCalled();
  }
);

it.each(["logs", "command"])(
  "preserves the primary %s failure while retiring owned storage",
  async (operation) => {
    const fs = await createMemFs();
    const failure = new Error("lookup denied");
    fs.lookup = async () => {
      throw failure;
    };
    const destroy = vi.spyOn(fs, "destroy").mockRejectedValue(new Error("close failed"));
    host.open.mockResolvedValue(fs);
    try {
      await expect(
        operation === "logs" ? ensureSafeRunLogDir(logs) : resolvePoeCommandExecution(command)
      ).rejects.toBe(failure);
      expect(destroy).toHaveBeenCalledOnce();
    } finally {
      destroy.mockRestore();
    }
  }
);

it("attempts destruction even if the retained log root cannot be forgotten", async () => {
  const fs = await createMemFs();
  await mkdirFusePath(fs, "/home/user/.poe-code", { recursive: true });
  const forget = fs.forget.bind(fs);
  let canFail = false;
  const mkdir = fs.mkdir!.bind(fs);
  fs.mkdir = async (...args) => {
    const result = await mkdir(...args);
    canFail = true;
    return result;
  };
  const failure = new Error("forget failed");
  fs.forget = async (...args) => {
    await forget(...args);
    if (canFail) throw failure;
  };
  const destroy = vi.spyOn(fs, "destroy");
  host.open.mockResolvedValue(fs);
  await expect(ensureSafeRunLogDir(logs)).rejects.toBe(failure);
  expect(destroy).toHaveBeenCalledOnce();
});

it("retires owned storage when a log consumer stops at a yield", async () => {
  const fs = await createMemFs({ "/tmp/poe-jobs/owned.log": "data" });
  const destroy = vi.spyOn(fs, "destroy");
  host.open.mockResolvedValue(fs);
  const stream = streamLogFile({}, "owned", {})[Symbol.asyncIterator]();
  expect(await stream.next()).toMatchObject({ value: { data: "data" } });
  expect(destroy).not.toHaveBeenCalled();
  await stream.return!();
  expect(destroy).toHaveBeenCalledOnce();
});
