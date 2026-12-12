import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { mkdirFusePath, readFuseDirectory, readFuseFile, symlinkFusePath } from "@poe-platform/safe-fs/runtime-core";
import { withFileLock, writeAtomically } from "../src/backends/utils.js";

vi.mock("../src/native.js", () => ({ native: {} }));

it("publishes task data and releases locks through native FUSE", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await withFileLock(fs, "/tasks/store.lock", () => writeAtomically(fs, "/tasks/store.yaml", "tasks: []\n"));
    expect(new TextDecoder().decode(await readFuseFile(fs, "/tasks/store.yaml"))).toBe("tasks: []\n");
    expect((await readFuseDirectory(fs, "/tasks")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["store.yaml"]);
    await expect(withFileLock(fs, "/tasks/store.lock", async () => { throw new Error("operation failed"); })).rejects.toThrow("operation failed");
    expect((await readFuseDirectory(fs, "/tasks")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["store.yaml"]);
  } finally { await fs.destroy(); }
});

it("rejects task lock paths that traverse symlinks", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/outside");
  await symlinkFusePath(fs, "/outside", "/tasks");
  try {
    await expect(withFileLock(fs, "/tasks/store.lock", async () => { throw new Error("must not run"); })).rejects.toThrow(/symlink|symbolic/i);
    expect(await readFuseDirectory(fs, "/outside")).toEqual([]);
  } finally { await fs.destroy(); }
});
