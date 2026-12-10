import { readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";

export async function snapshotFiles(fs: ReturnType<typeof createMemoryFuseFileSystem>, directory = "/work"): Promise<Record<string, Uint8Array | null>> {
  const files: Record<string, Uint8Array | null> = {};
  for (const entry of await readFuseDirectory(fs, directory)) {
    const path = `${directory}/${Buffer.from(entry.name).toString()}`;
    if (entry.type === "directory") {
      files[path] = null;
      Object.assign(files, await snapshotFiles(fs, path));
    } else {
      files[path] = await readFuseFile(fs, path);
    }
  }
  return files;
}
