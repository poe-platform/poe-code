import { statFusePath, readlinkFusePath } from "@poe-platform/safe-fs/runtime-core";
import type { MemoryRuntime } from "./filesystem.js";
import { openDefaultFileSystem } from "#memory-platform";
import { posixPath as path } from "@poe-platform/safe-fs/runtime-core";
import { hasOwnErrorCode } from "./errors.js";
import type { MemoryRoot } from "./types.js";
export const MEMORY_INDEX_RELPATH = "INDEX.md";
export const MEMORY_LOG_RELPATH = "LOG.md";
export const MEMORY_PAGES_DIR_RELPATH = "pages";
export const MEMORY_CACHE_DIR_RELPATH = ".cache";
export const MEMORY_INGEST_CACHE_DIR_RELPATH = `${MEMORY_CACHE_DIR_RELPATH}/ingest`;
export class MemoryPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MemoryPathError";
  }
}
export function resolveMemoryRoot(cwd: string): MemoryRoot {
  return path.resolve(cwd, ".poe-code", "memory");
}
export function assertSafeRelPath(input: string): string {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    throw new MemoryPathError("Expected a non-empty relative path.");
  }
  const slashNormalized = trimmed.replaceAll("\\", "/");
  if (
    path.isAbsolute(slashNormalized) ||
    (slashNormalized.length >= 3 && slashNormalized[1] === ":" && slashNormalized[2] === "/")
  ) {
    throw new MemoryPathError(`Expected a relative path, received absolute path "${input}".`);
  }
  const normalized = path.normalize(slashNormalized);
  if (normalized === "." || normalized.length === 0) {
    throw new MemoryPathError("Expected a relative path to a file or directory.");
  }
  if (normalized === ".." || normalized.startsWith("../")) {
    throw new MemoryPathError(`Relative path "${input}" cannot escape the memory root.`);
  }
  return normalized;
}
export async function assertNoSymlinkSegments(
  root: MemoryRoot,
  relPath: string,
  runtime: MemoryRuntime = {}
): Promise<void> {
  const owned = runtime.fs === undefined;
  const fs = runtime.fs ?? (await openDefaultFileSystem("/"));
  runtime = { ...runtime, fs };
  let failed = false;
  try {
    const normalizedRelPath = assertSafeRelPath(relPath);
    await assertMemoryRootIsNotSymlink(root, runtime);
    let currentPath = root;
    for (const segment of normalizedRelPath.split("/")) {
      currentPath = path.join(currentPath, segment);
      try {
        const stat = await statFusePath(fs, currentPath, {
          signal: runtime.signal,
          followFinal: false
        });
        if (stat.type === "symlink") {
          throw new MemoryPathError(`Memory path "${relPath}" cannot traverse a symbolic link.`);
        }
      } catch (error) {
        if (isMissing(error)) {
          return;
        }
        throw error;
      }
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
export async function assertMemoryRootIsNotSymlink(
  root: MemoryRoot,
  runtime: MemoryRuntime = {}
): Promise<void> {
  const owned = runtime.fs === undefined;
  const fs = runtime.fs ?? (await openDefaultFileSystem("/"));
  runtime = { ...runtime, fs };
  let failed = false;
  try {
    const absoluteRoot = path.resolve(root);
    const pathRoot = "/";
    let currentPath = pathRoot;
    for (const segment of absoluteRoot.slice(pathRoot.length).split(path.sep).filter(Boolean)) {
      currentPath = path.join(currentPath, segment);
      try {
        const stat = await statFusePath(fs, currentPath, {
          signal: runtime.signal,
          followFinal: false
        });
        if (stat.type === "symlink") {
          if (await isAllowedMacSystemAlias(currentPath, runtime)) {
            continue;
          }
          throw new MemoryPathError(`Memory root "${root}" cannot be a symbolic link.`);
        }
      } catch (error) {
        if (isMissing(error)) {
          return;
        }
        throw error;
      }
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
async function isAllowedMacSystemAlias(
  currentPath: string,
  runtime: MemoryRuntime = {}
): Promise<boolean> {
  const owned = runtime.fs === undefined;
  const fs = runtime.fs ?? (await openDefaultFileSystem("/"));
  runtime = { ...runtime, fs };
  let failed = false;
  try {
    if (currentPath !== "/var") {
      return false;
    }
    try {
      const target = await readlinkFusePath(fs, currentPath, { signal: runtime.signal });
      return target === "/private/var" || target === "private/var";
    } catch {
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
function isMissing(error: unknown): boolean {
  return hasOwnErrorCode(error, "ENOENT");
}
