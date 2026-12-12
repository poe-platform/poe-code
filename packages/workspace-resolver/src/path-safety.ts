import { posixPath as path } from "@poe-platform/safe-fs/contracts";
import { hasOwnErrorCode } from "./error-codes.js";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { statFusePath } from "@poe-platform/safe-fs/runtime-core";

export async function assertPathHasNoSymbolicLinks(
  fs: FuseFileSystem,
  target: string
): Promise<void> {
  const absolutePath = path.resolve(target);
  const root = "/";
  let currentPath = root;

  for (const segment of absolutePath.slice(root.length).split(path.sep).filter(Boolean)) {
    currentPath = path.join(currentPath, segment);
    try {
      if ((await statFusePath(fs, currentPath, { followFinal: false })).type === "symlink") {
        throw new Error(`Workspace path "${target}" must not be a symbolic link.`);
      }
    } catch (error) {
      if (isNotFoundError(error)) {
        return;
      }
      throw error;
    }
  }
}

function isNotFoundError(error: unknown): boolean {
  return hasOwnErrorCode(error, "ENOENT");
}
