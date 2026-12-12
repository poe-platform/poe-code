import { posixPath, type FuseFileSystem, type FuseInode } from "@poe-platform/safe-fs/contracts";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { mkdirFusePath, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { onTestFinished } from "vitest";

export async function createFs(files: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const [path, text] of Object.entries(files)) {
    await mkdirFusePath(fs, posixPath.dirname(path), { recursive: true });
    await writeFuseFile(fs, path, new TextEncoder().encode(text));
  }
  return fs;
}

export async function entryPath(fs: FuseFileSystem, parent: FuseInode, name: Uint8Array): Promise<string> {
  const directory = new TextDecoder().decode((await fs.getpath!(parent)).bytes());
  return (directory === "/" ? "" : directory) + "/" + new TextDecoder().decode(name);
}
