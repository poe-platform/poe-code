import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { mkdirFusePath, readFuseDirectory, readFuseFile, renameFusePath, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";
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

it("preserves a replacement registry temporary after a partial write failure", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const registry = "/repo/worktrees.yaml";
  await mkdirFusePath(fs, "/repo");
  let temporary: string | undefined;
  let inode: import("@poe-platform/safe-fs/contracts").FuseInode | undefined;
  const create = fs.create!.bind(fs);
  vi.spyOn(fs, "create").mockImplementation(async (parent, name, options) => {
    const entry = await create(parent, name, options);
    if (temporary === undefined && new TextDecoder().decode(name).startsWith("worktrees.yaml.tmp-")) {
      temporary = `/repo/${new TextDecoder().decode(name)}`;
      inode = entry.ino;
    }
    return entry;
  });
  const write = fs.write!.bind(fs);
  vi.spyOn(fs, "write").mockImplementation(async (ino, handle, offset, bytes, options) => {
    if (ino === inode) {
      await write(ino, handle, offset, new TextEncoder().encode("partial"), options);
      inode = undefined;
      await renameFusePath(fs, temporary!, `${temporary}.moved`);
      await writeFuseFile(fs, temporary!, new TextEncoder().encode("foreign"));
      throw new Error("injected registry failure");
    }
    return write(ino, handle, offset, bytes, options);
  });
  await expect(writeRegistry(registry, { worktrees: [] }, fs)).rejects.toThrow("injected registry failure");
  expect(temporary).toBeDefined();
  expect(new TextDecoder().decode(await readFuseFile(fs, temporary!))).toBe("foreign");
  expect(new TextDecoder().decode(await readFuseFile(fs, `${temporary}.moved`))).toBe("partial");
});
