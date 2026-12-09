import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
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
  const { mkdirFusePath, writeFuseFile } = await import("@poe-code/safe-fs/core");
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/workspace");
  await writeFuseFile(fs, "/workspace/marker.txt", new TextEncoder().encode("native content"));
  const destroy = vi.spyOn(fs, "destroy");
  vi.mocked(openHostSourceFileSystem).mockResolvedValueOnce(fs);
  const stdout = createSink(), stderr = createSink();
  const result = await runCli(["--fs", "script.ajs"], {
    cwd: "/workspace", stdout, stderr,
    stat: async () => { if (outcome === "validation") throw new Error("validation failed"); return { isFile: () => true }; },
    readFile: async () => outcome === "script" ? 'throw Error("script failed");' : 'import { readFile } from "fs"; return await readFile("marker.txt", "utf8");'
  });
  expect(result === 0).toBe(outcome === "success");
  expect(destroy).toHaveBeenCalledOnce();
  if (outcome === "success") expect(stdout.output()).toContain("native content");
  else expect(stderr.output()).toContain(`${outcome} failed`);
});
it("reports an owned close failure after a successful operation", async () => {
  const fs = createMemoryFuseFileSystem(), reason = new Error("close failed");
  vi.spyOn(fs, "destroy").mockRejectedValue(reason);
  vi.mocked(openHostSourceFileSystem).mockResolvedValueOnce(fs);
  await expect(withFileSystem(undefined, async () => "ok")).rejects.toBe(reason);
});
