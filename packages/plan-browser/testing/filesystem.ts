import path from "node:path";
import { onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

export async function createNativeFs(files: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const directory of ["/repo", "/home/test"])
    await mkdirFusePath(fs, directory, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    await mkdirFusePath(fs, path.dirname(name), { recursive: true });
    await writeFuseFile(fs, name, new TextEncoder().encode(content));
  }
  return fs;
}
