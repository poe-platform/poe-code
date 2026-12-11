import { readFuseFile, statFusePath } from "@poe-platform/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";

import { hasOwnErrorCode } from "./error-codes.js";

/**
 * Check if an error is a "file not found" (ENOENT) error.
 */
export function isNotFound(error: unknown): boolean {
  return hasOwnErrorCode(error, "ENOENT");
}

/**
 * Read a file if it exists, returning null if not found.
 */
export async function readFileIfExists(fs: FuseFileSystem, target: string): Promise<string | null> {
  try {
    return await new TextDecoder("utf-8", { ignoreBOM: true }).decode(
      await readFuseFile(fs, target)
    );
  } catch (error) {
    if (isNotFound(error)) {
      return null;
    }
    throw error;
  }
}

/**
 * Check if a path exists (file or directory).
 */
export async function pathExists(fs: FuseFileSystem, target: string): Promise<boolean> {
  try {
    await statFusePath(fs, target);
    return true;
  } catch (error) {
    if (isNotFound(error)) {
      return false;
    }
    throw error;
  }
}

/**
 * Create an ISO timestamp safe for use in filenames.
 * Replaces colons and dots with dashes.
 */
export function createTimestamp(): string {
  return new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
}
