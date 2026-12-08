import type { MemoryFileSystem } from "../../../src/fs/memory/index.js";

export async function snapshotFiles(fs: MemoryFileSystem, directory = "/work"): Promise<Record<string, Uint8Array | null>> {
  const files: Record<string, Uint8Array | null> = {};
  for (const entry of await fs.readdir(directory)) {
    const path = `${directory}/${entry.name}`;
    if (entry.type === "directory") {
      files[path] = null;
      Object.assign(files, await snapshotFiles(fs, path));
    } else {
      files[path] = await fs.readFile(path);
    }
  }
  return files;
}
