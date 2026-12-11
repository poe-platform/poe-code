import { mkdirFusePath, writeFuseFile, type FuseFileSystem } from "@poe-platform/safe-fs/core";
export { createFs, readText, readTree } from "../../../tests/helpers/config-filesystem.js";

export async function seedFiles(fs: FuseFileSystem, files: Record<string, string | null>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const parent = path.slice(0, path.lastIndexOf("/")) || "/";
    await mkdirFusePath(fs, content === null ? path : parent, { recursive: true });
    if (content !== null) await writeFuseFile(fs, path, new TextEncoder().encode(content));
  }
}
