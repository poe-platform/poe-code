import {
  mkdirFusePath,
  removeFusePath,
  rmdirFusePath,
  writeFuseFile,
  statFusePath
} from "@poe-platform/safe-fs/runtime-core";
import type { MemoryRuntime } from "./filesystem.js";
import { openDefaultFileSystem } from "#memory-platform";
import { posixPath as path } from "@poe-platform/safe-fs/runtime-core";
import { hasOwnErrorCode } from "./errors.js";
import {
  assertMemoryRootIsNotSymlink,
  MEMORY_INDEX_RELPATH,
  MEMORY_LOG_RELPATH,
  MEMORY_PAGES_DIR_RELPATH
} from "./paths.js";
import type { MemoryRoot } from "./types.js";
export async function initMemory(root: MemoryRoot, runtime: MemoryRuntime = {}): Promise<void> {
  const owned = runtime.fs === undefined;
  const fs = runtime.fs ?? (await openDefaultFileSystem("/"));
  runtime = { ...runtime, fs };
  let failed = false;
  try {
    await assertMemoryRootIsNotSymlink(root, runtime);
    const rootExisted = await pathExists(root, runtime);
    const pagesPath = path.join(root, MEMORY_PAGES_DIR_RELPATH);
    const pagesExisted = await pathExists(pagesPath, runtime);
    const indexPath = path.join(root, MEMORY_INDEX_RELPATH);
    const logPath = path.join(root, MEMORY_LOG_RELPATH);
    let indexCreated = false;
    let logCreated = false;
    try {
      await mkdirFusePath(fs, pagesPath, { recursive: true, signal: runtime.signal });
      await assertMemoryRootIsNotSymlink(root, runtime);
      indexCreated = await writeFileIfMissing(indexPath, "# Memory index\n", runtime);
      logCreated = await writeFileIfMissing(logPath, "", runtime);
    } catch (error) {
      if (logCreated) {
        await removeFusePath(fs, logPath).catch(() => undefined);
      }
      if (indexCreated) {
        await removeFusePath(fs, indexPath).catch(() => undefined);
      }
      if (!pagesExisted) {
        await rmdirFusePath(fs, pagesPath).catch(() => undefined);
      }
      if (!rootExisted) {
        await rmdirFusePath(fs, root).catch(() => undefined);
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
async function writeFileIfMissing(
  filePath: string,
  content: string,
  runtime: MemoryRuntime = {}
): Promise<boolean> {
  const owned = runtime.fs === undefined;
  const fs = runtime.fs ?? (await openDefaultFileSystem("/"));
  runtime = { ...runtime, fs };
  let failed = false;
  try {
    try {
      await writeFuseFile(fs, filePath, new TextEncoder().encode(content), {
        flag: "wx",
        signal: runtime.signal
      });
      return true;
    } catch (error) {
      if (!hasOwnErrorCode(error, "EEXIST")) {
        await removeFusePath(fs, filePath).catch(() => undefined);
        throw error;
      }
      return false;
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
async function pathExists(targetPath: string, runtime: MemoryRuntime = {}): Promise<boolean> {
  const owned = runtime.fs === undefined;
  const fs = runtime.fs ?? (await openDefaultFileSystem("/"));
  runtime = { ...runtime, fs };
  let failed = false;
  try {
    try {
      await statFusePath(fs, targetPath, { signal: runtime.signal });
      return true;
    } catch (error) {
      if (hasOwnErrorCode(error, "ENOENT")) {
        return false;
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
