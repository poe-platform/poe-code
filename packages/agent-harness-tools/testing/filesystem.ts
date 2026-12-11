import { onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { dirname, mkdirFusePath, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";

export async function createMemFs(files: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const [path, text] of Object.entries(files)) {
    await mkdirFusePath(fs, dirname(path), { recursive: true });
    await writeFuseFile(fs, path, new TextEncoder().encode(text));
  }
  return fs;
}
