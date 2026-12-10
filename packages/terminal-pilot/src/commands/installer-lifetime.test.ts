import { createMemoryFs } from "toolcraft/testing";
import { beforeEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { mkdirFusePath } from "@poe-platform/safe-fs/core";
import { openRealFuseFileSystem } from "@poe-platform/safe-fs/fs/real";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import type { RuntimeLogger } from "toolcraft";
import { install } from "./install.js";
import { uninstall } from "./uninstall.js";

vi.mock("@poe-platform/safe-fs/fs/real", () => ({ openRealFuseFileSystem: vi.fn() }));
beforeEach(() => vi.mocked(openRealFuseFileSystem).mockReset());
function context(fs?: FuseFileSystem) {
  return {
    fetch: globalThis.fetch,
    fs: createMemoryFs(),
    env: { get: () => undefined }, progress() {}, secrets: {},
    diagnostics: { level: "silent", emit() {} } satisfies RuntimeLogger,
    params: { agent: "codex" },
    terminalPilotInstaller: { cwd: "/project", homeDir: "/home/test", ...(fs ? { fs } : {}) }
  };
}
for (const command of [install, uninstall]) {
  it(`${command.name} destroys only its owned native filesystem`, async () => {
    for (const borrowed of [false, true]) {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/project", { recursive: true });
      await mkdirFusePath(fs, "/home/test", { recursive: true });
      vi.mocked(openRealFuseFileSystem).mockResolvedValueOnce(fs);
      const destroy = vi.spyOn(fs, "destroy");
      await command.handler(context(borrowed ? fs : undefined));
      expect(destroy).toHaveBeenCalledTimes(borrowed ? 0 : 1);
      if (borrowed) await fs.destroy();
      vi.mocked(openRealFuseFileSystem).mockReset();
    }
  });
  it(`${command.name} preserves its failure across owned cleanup failure`, async () => {
    const fs = createMemoryFuseFileSystem();
    const primary = new Error("filesystem denied");
    const destroy = fs.destroy.bind(fs);
    const lookup = vi.spyOn(fs, "lookup").mockRejectedValue(primary);
    vi.spyOn(fs, "destroy").mockImplementation(async () => { await destroy(); throw new Error("cleanup failed"); });
    vi.mocked(openRealFuseFileSystem).mockResolvedValueOnce(fs);
    await expect(command.handler(context())).rejects.toBe(primary);
    expect(lookup).toHaveBeenCalled();
    expect(fs.destroy).toHaveBeenCalledOnce();
  });
  it(`${command.name} reports owned cleanup failure after success`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/project", { recursive: true });
    const failure = new Error("cleanup failed");
    const destroy = fs.destroy.bind(fs);
    vi.spyOn(fs, "destroy").mockImplementation(async () => { await destroy(); throw failure; });
    vi.mocked(openRealFuseFileSystem).mockResolvedValueOnce(fs);
    await expect(command.handler(context())).rejects.toBe(failure);
  });
}
