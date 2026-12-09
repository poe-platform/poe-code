import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readRegistry, writeRegistry } from "./registry.js";

it("reads and updates registries through the shared native filesystem", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/repo/.poe-code", { recursive: true });
  await writeFuseFile(fs, "/repo/.poe-code/worktrees.yaml", new TextEncoder().encode("worktrees: []\n"));
  expect(await readRegistry("/repo/.poe-code/worktrees.yaml", fs)).toEqual({ worktrees: [] });
  await writeRegistry("/repo/.poe-code/worktrees.yaml", { worktrees: [] }, fs);
  expect((await readFuseDirectory(fs, "/repo/.poe-code")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["worktrees.yaml"]);
  expect((await fs.getattr(fs.root)).type).toBe("directory");
});
