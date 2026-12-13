import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { statFusePath } from "@poe-platform/safe-fs/runtime-core";
import { openRealFuseFileSystem as openDefaultFileSystem } from "@poe-platform/safe-fs/fs/real";
import path from "node:path";
import { hasOwnErrorCode } from "../errors.js";

export async function withStateFileSystem<T>(
  injected: FuseFileSystem | undefined,
  operation: (fs: FuseFileSystem) => Promise<T>
): Promise<T> {
  const fs = injected ?? (await openDefaultFileSystem("/"));
  let failed = false;
  try {
    return await operation(fs);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    if (!injected)
      await fs.destroy().catch((error) => {
        if (!failed) throw error;
      });
  }
}

export function isNotFoundError(error: unknown): boolean {
  return hasOwnErrorCode(error, "ENOENT");
}

export async function assertPathHasNoSymbolicLinks(
  fs: FuseFileSystem,
  targetPath: string,
  message: string
): Promise<void> {
  const absolutePath = path.resolve(targetPath);
  const root = path.parse(absolutePath).root;
  let inspectedPath = root;

  for (const segment of absolutePath.slice(root.length).split(path.sep).filter(Boolean)) {
    inspectedPath = path.join(inspectedPath, segment);
    try {
      if ((await statFusePath(fs, inspectedPath, { followFinal: false })).type === "symlink") {
        throw new Error(`${message}: ${targetPath}`);
      }
    } catch (error) {
      if (isNotFoundError(error)) {
        return;
      }

      throw error;
    }
  }
}
