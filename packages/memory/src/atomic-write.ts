import { writeFuseFile, renameFusePath, removeFusePath } from "@poe-platform/safe-fs/runtime-core";
import type { MemoryRuntime } from "./filesystem.js";
import { openDefaultFileSystem } from "#memory-platform";
import { hasOwnErrorCode } from "./errors.js";
export async function writeFileAtomically(
  filePath: string,
  content: string,
  runtime: MemoryRuntime = {}
): Promise<void> {
  const owned = runtime.fs === undefined;
  const fs = runtime.fs ?? (await openDefaultFileSystem("/"));
  runtime = { ...runtime, fs };
  let failed = false;
  try {
    const tempPath = `${filePath}.${crypto.randomUUID()}.tmp`;
    let tempCreated = false;
    try {
      await writeFuseFile(fs, tempPath, new TextEncoder().encode(content), {
        flag: "wx",
        signal: runtime.signal
      });
      tempCreated = true;
      await renameFusePath(fs, tempPath, filePath, { signal: runtime.signal });
      tempCreated = false;
    } catch (error) {
      if (tempCreated || !isExistingPath(error)) {
        await removeFusePath(fs, tempPath).catch(() => undefined);
      }
      throw error;
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    if (owned)
      await fs.destroy().catch((error) => {
        if (!failed) throw error;
      });
  }
}
function isExistingPath(error: unknown): boolean {
  return hasOwnErrorCode(error, "EEXIST");
}
