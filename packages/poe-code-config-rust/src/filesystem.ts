import { readFuseFile, statFusePath } from "@poe-platform/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { hasOwnErrorCode } from "./errors.js";
export function isNotFound(error: unknown): boolean {
  return hasOwnErrorCode(error, "ENOENT");
}
export function createTimestamp(): string {
  return new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
}
export async function readFileIfExists(fs: FuseFileSystem, target: string): Promise<string | null> {
  try {
    return await readFuseFile(fs, target).then((bytes) =>
      new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
    );
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}
export async function pathExists(fs: FuseFileSystem, target: string): Promise<boolean> {
  try {
    await statFusePath(fs, target);
    return true;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}
