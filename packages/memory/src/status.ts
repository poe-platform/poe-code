import { statFusePath } from "@poe-platform/safe-fs/runtime-core";
import type { MemoryRuntime } from "./filesystem.js";
import { openDefaultFileSystem } from "#memory-platform";
import { posixPath as path } from "@poe-platform/safe-fs/runtime-core";
import { hasOwnErrorCode } from "./errors.js";
import {
  assertMemoryRootIsNotSymlink,
  assertNoSymlinkSegments,
  MEMORY_INDEX_RELPATH,
  MEMORY_LOG_RELPATH,
  MEMORY_PAGES_DIR_RELPATH
} from "./paths.js";
import { collectMarkdownRelPaths } from "./pages.js";
import type { MemoryRoot } from "./types.js";
export async function statusOf(
  root: MemoryRoot,
  runtime: MemoryRuntime = {}
): Promise<{
  pageCount: number;
  totalBytes: number;
  lastWriteAt: string | null;
  initialized: boolean;
}> {
  const owned = runtime.fs === undefined;
  const fs = runtime.fs ?? (await openDefaultFileSystem("/"));
  runtime = { ...runtime, fs };
  let failed = false;
  try {
    await assertMemoryRootIsNotSymlink(root, runtime);
    if (
      !(await pathExists(root, runtime)) ||
      !(await pathExists(path.join(root, MEMORY_INDEX_RELPATH), runtime)) ||
      !(await pathExists(path.join(root, MEMORY_LOG_RELPATH), runtime)) ||
      !(await pathExists(path.join(root, MEMORY_PAGES_DIR_RELPATH), runtime))
    ) {
      return {
        pageCount: 0,
        totalBytes: 0,
        lastWriteAt: null,
        initialized: false
      };
    }
    const [pageRelPaths, markdownRelPaths] = await Promise.all([
      collectMarkdownRelPaths(root, MEMORY_PAGES_DIR_RELPATH, runtime),
      collectMarkdownRelPaths(root, undefined, runtime)
    ]);
    let totalBytes = 0;
    let lastWriteAtMs = Number.NEGATIVE_INFINITY;
    for (const relPath of markdownRelPaths) {
      await assertNoSymlinkSegments(root, relPath, runtime);
      const stat = await statFusePath(fs, path.join(root, relPath), { signal: runtime.signal });
      totalBytes += Number(stat.size);
      lastWriteAtMs = Math.max(lastWriteAtMs, Number(stat.mtimeNs) / 1e6);
    }
    return {
      pageCount: pageRelPaths.length,
      totalBytes,
      lastWriteAt: Number.isFinite(lastWriteAtMs) ? new Date(lastWriteAtMs).toISOString() : null,
      initialized: true
    };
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
