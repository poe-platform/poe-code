import { realpathFusePath, readFuseFile, statFusePath } from "@poe-platform/safe-fs/runtime-core";
import type { MemoryRuntime } from "./filesystem.js";
import { openDefaultFileSystem } from "#memory-platform";
import { posixPath as path } from "@poe-platform/safe-fs/runtime-core";
import { countTokens as defaultCountTokens } from "#memory-platform";
import { hasOwnErrorCode } from "./errors.js";
import { listPages } from "./pages.js";
import type { MemoryRoot, TokenStats } from "./types.js";
export async function computeTokenStats(
  root: MemoryRoot,
  runtime: MemoryRuntime = {}
): Promise<TokenStats> {
  const countTokens = runtime.countTokens ?? defaultCountTokens;
  const owned = runtime.fs === undefined;
  const fs = runtime.fs ?? (await openDefaultFileSystem("/"));
  runtime = { ...runtime, fs };
  let failed = false;
  try {
    if (!(await pathExists(root, runtime))) {
      return {
        memoryTokens: 0,
        sourceTokens: 0,
        reductionRatio: 0,
        missingSources: []
      };
    }
    const pages = await listPages(root, runtime);
    let memoryTokens = 0;
    const sourcePaths = new Set<string>();
    for (const page of pages) {
      memoryTokens += countTokens(page.body);
      for (const source of page.frontmatter.sources ?? []) {
        const normalized = source.path.trim();
        if (normalized.length > 0) {
          sourcePaths.add(normalized);
        }
      }
    }
    const repoRoot = path.resolve(root, "..", "..");
    let sourceTokens = 0;
    const missingSources: string[] = [];
    for (const sourcePath of sourcePaths) {
      if (isUrlLike(sourcePath)) {
        continue;
      }
      if (path.isAbsolute(sourcePath)) {
        missingSources.push(sourcePath);
        continue;
      }
      const absPath = path.resolve(repoRoot, sourcePath);
      if (!isWithinRoot(repoRoot, absPath)) {
        missingSources.push(sourcePath);
        continue;
      }
      try {
        const realPath = await realpathFusePath(fs, absPath, { signal: runtime.signal });
        if (!isWithinRoot(repoRoot, realPath)) {
          missingSources.push(sourcePath);
          continue;
        }
        const content = await readFuseFile(fs, absPath, { signal: runtime.signal }).then((bytes) =>
          new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
        );
        sourceTokens += countTokens(content);
      } catch (error) {
        if (isMissing(error)) {
          missingSources.push(sourcePath);
          continue;
        }
        throw error;
      }
    }
    missingSources.sort((left, right) => left.localeCompare(right));
    const reductionRatio = sourceTokens === 0 ? 0 : sourceTokens / Math.max(memoryTokens, 1);
    return {
      memoryTokens,
      sourceTokens,
      reductionRatio,
      missingSources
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
      if (isMissing(error)) {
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
function isMissing(error: unknown): boolean {
  return hasOwnErrorCode(error, "ENOENT");
}
function isUrlLike(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol.length > 1 && value.includes("://");
  } catch {
    return false;
  }
}
function isWithinRoot(root: string, absPath: string): boolean {
  const relative = path.relative(root, absPath);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}
