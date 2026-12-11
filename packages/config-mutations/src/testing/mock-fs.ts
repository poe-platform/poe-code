import { posixPath as path, type FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { mkdirFusePath, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";

/** Seed native memory storage. The caller owns the returned filesystem. */
export async function createMockFs(
  initialFiles: Record<string, string> = {},
  homeDir = "/home/test"
): Promise<FuseFileSystem> {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, homeDir, { recursive: true });
    for (const [name, text] of Object.entries(initialFiles)) {
      const absolutePath = name.startsWith("~/") ? path.join(homeDir, name.slice(2)) : name;
      await mkdirFusePath(fs, path.dirname(absolutePath), { recursive: true });
      await writeFuseFile(fs, absolutePath, new TextEncoder().encode(text));
    }
    return fs;
  } catch (error) {
    await fs.destroy().catch(() => undefined);
    throw error;
  }
}
