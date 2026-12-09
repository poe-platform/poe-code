import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";

import { beforeEach, expect, it, vi } from "vitest";
import { vol } from "memfs";

import { openRealFuseFileSystem } from "@poe-code/safe-fs/node";
import { createWorkspaceFileSystem, runSafeBashCli } from "./safe-bash-main.js";

vi.mock("@poe-code/safe-fs/node", () => ({ openRealFuseFileSystem: vi.fn() }));
vi.mock("node:fs", async () => {
  const { fs } = await import("memfs");
  return { ...fs, default: fs };
});
beforeEach(() => { vol.reset(); vi.mocked(openRealFuseFileSystem).mockReset(); });

it.each(["/", "/host/project"])("releases owned native host roots after script admission fails at %s", async workspaceRoot => {
  const memory = createMemoryFuseFileSystem();
  const core = memory;
  const destroy = vi.spyOn(core, "destroy");
  vi.mocked(openRealFuseFileSystem).mockResolvedValue(core);
  expect(await runSafeBashCli(["missing.sh"], {
    workspaceRoot, cwd: workspaceRoot, homeDir: "/home", stderr: () => {}
  })).toBe(127);
  expect(openRealFuseFileSystem).toHaveBeenCalledWith(workspaceRoot);
  expect(destroy).toHaveBeenCalledOnce();
});

it.each(["/", "/host/project"])("borrows injected workspace roots at %s", async workspaceRoot => {
  const core = createMemoryFuseFileSystem();
  const view = await createWorkspaceFileSystem({ workspaceRoot, workspaceBackend: core, homeDir: "/home" });
  await view.fs.destroy();
  expect((await core.getattr(core.root)).type).toBe("directory");
  await core.destroy();
});
