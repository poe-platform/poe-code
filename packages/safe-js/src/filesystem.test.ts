import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { openHostSourceFileSystem } from "#safe-js-platform";
import { withFileSystem } from "./filesystem.js";
vi.mock("#safe-js-platform", async importOriginal => ({
  ...await importOriginal<typeof import("#safe-js-platform")>(),
  openHostSourceFileSystem: vi.fn()
}));
it("borrows supplied cores and closes owned cores after asynchronous work", async () => {
  const fs = createMemoryFuseFileSystem(), destroy = vi.spyOn(fs, "destroy");
  expect(await withFileSystem(fs, async core => core)).toBe(fs);
  expect(destroy).not.toHaveBeenCalled();
  vi.mocked(openHostSourceFileSystem).mockResolvedValueOnce(fs);
  await withFileSystem(undefined, async core => {
    expect(core).toBe(fs);
    await Promise.resolve();
    expect(destroy).not.toHaveBeenCalled();
  });
  expect(destroy).toHaveBeenCalledOnce();
});
it("preserves the operation error over a failing owned close", async () => {
  const fs = createMemoryFuseFileSystem(), primary = new Error("operation failed");
  vi.spyOn(fs, "destroy").mockRejectedValue(new Error("close failed"));
  vi.mocked(openHostSourceFileSystem).mockResolvedValueOnce(fs);
  await expect(withFileSystem(undefined, async () => { throw primary; })).rejects.toBe(primary);
});

it.each(["success", "script", "validation"])("owns native --fs authority through CLI %s without an injected adapter or config", async outcome => {
  const { runCli } = await import("./cli.js");
  const { createSink } = await import("../test/sinks.js");
  const { mkdirFusePath, writeFuseFile } = await import("@poe-platform/safe-fs/core");
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/workspace");
  await writeFuseFile(fs, "/workspace/marker.txt", new TextEncoder().encode("native content"));
  if (outcome !== "validation") {
    const source = outcome === "script" ? 'throw Error("script failed");' : 'import { readFile } from "fs"; return await readFile("marker.txt", "utf8");';
    await writeFuseFile(fs, "/workspace/script.ajs", new TextEncoder().encode(source));
  }
  const destroy = vi.spyOn(fs, "destroy");
  vi.mocked(openHostSourceFileSystem).mockResolvedValueOnce(fs);
  const stdout = createSink(), stderr = createSink();
  const result = await runCli(["--fs", "script.ajs"], { cwd: "/workspace", stdout, stderr });
  expect(result === 0).toBe(outcome === "success");
  expect(destroy).toHaveBeenCalledOnce();
  if (outcome === "success") expect(stdout.output()).toContain("native content");
  else expect(stderr.output()).toContain(outcome === "validation" ? "File not found" : "script failed");
});
it("reports an owned close failure after a successful operation", async () => {
  const fs = createMemoryFuseFileSystem(), reason = new Error("close failed");
  vi.spyOn(fs, "destroy").mockRejectedValue(reason);
  vi.mocked(openHostSourceFileSystem).mockResolvedValueOnce(fs);
  await expect(withFileSystem(undefined, async () => "ok")).rejects.toBe(reason);
});

it("retires an owned source grant after an interrupted read settles", async () => {
  const { EventEmitter } = await import("node:events");
  const { createFs } = await import("../test/native-files.js");
  const { createSink } = await import("../test/sinks.js");
  const { runCli } = await import("./cli.js");
  const entry = 'export { value } from "./value.ajs";';
  const fs = await createFs({ "/entry.ajs": entry, "/value.ajs": "export const value = 1;" });
  const source = { ...fs, destroy: vi.fn(async () => {}) };
  const cliFs = { ...fs, destroy: vi.fn(async () => {}) };
  vi.mocked(openHostSourceFileSystem).mockResolvedValueOnce(cliFs).mockResolvedValueOnce(source);
  let entered!: () => void, resume!: () => void, disposed!: () => void;
  const reading = new Promise<void>(resolve => { entered = resolve; });
  const stalled = new Promise<void>(resolve => { resume = resolve; });
  const cleanup = new Promise<void>(resolve => { disposed = resolve; });
  source.destroy.mockImplementation(async () => { disposed(); });
  vi.spyOn(source, "read").mockImplementationOnce(async (...args) => {
    entered();
    await stalled;
    return fs.read(...args);
  });
  const process = new EventEmitter();
  const run = runCli(["--source-type", "module", "--source-root", "/", "entry.ajs"], {
    process, cwd: "/", stdout: createSink(), stderr: createSink()
  });
  try {
    await reading;
    process.emit("SIGINT");
    expect(await run).toBe(130);
    expect(cliFs.destroy).toHaveBeenCalledOnce();
    expect(source.destroy).not.toHaveBeenCalled();
  } finally {
    resume();
    await cleanup;
  }
});
