import { readFuseFile, statFusePath, readFuseDirectory } from "@poe-platform/safe-fs/runtime-core";
import type { MemoryRuntime } from "./filesystem.js";
import { openDefaultFileSystem } from "#memory-platform";
import { posixPath as path } from "@poe-platform/safe-fs/runtime-core";
import { hasOwnErrorCode } from "./errors.js";
import { parseFrontmatter } from "./frontmatter.js";
import {
  assertMemoryRootIsNotSymlink,
  assertNoSymlinkSegments,
  assertSafeRelPath,
  MEMORY_CACHE_DIR_RELPATH,
  MEMORY_PAGES_DIR_RELPATH
} from "./paths.js";
import type { MemoryPage, MemoryRoot } from "./types.js";
export async function listPages(
  root: MemoryRoot,
  runtime: MemoryRuntime = {}
): Promise<MemoryPage[]> {
  return await readMarkdownFilesUnder(root, MEMORY_PAGES_DIR_RELPATH, runtime);
}
export async function listMemoryFiles(
  root: MemoryRoot,
  runtime: MemoryRuntime = {}
): Promise<MemoryPage[]> {
  return await readMarkdownFilesUnder(root, "", runtime);
}
async function readMarkdownFilesUnder(
  root: MemoryRoot,
  startRelPath: string,
  runtime: MemoryRuntime = {}
): Promise<MemoryPage[]> {
  const relPaths = await collectMarkdownRelPaths(root, startRelPath, runtime);
  const pages = await Promise.all(
    relPaths.map(async (relPath) => readPage(root, relPath, runtime))
  );
  return pages.sort((left, right) => left.relPath.localeCompare(right.relPath));
}
export async function readPage(
  root: MemoryRoot,
  relPath: string,
  runtime: MemoryRuntime = {}
): Promise<MemoryPage> {
  const owned = runtime.fs === undefined;
  const fs = runtime.fs ?? (await openDefaultFileSystem("/"));
  runtime = { ...runtime, fs };
  let failed = false;
  try {
    const normalizedRelPath = assertMarkdownRelPath(relPath);
    await assertNoSymlinkSegments(root, normalizedRelPath, runtime);
    const absPath = path.join(root, normalizedRelPath);
    const [content, stat] = await Promise.all([
      readFuseFile(fs, absPath, { signal: runtime.signal }).then((bytes) =>
        new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
      ),
      statFusePath(fs, absPath, { signal: runtime.signal })
    ]);
    try {
      const parsed = parseFrontmatter(content);
      return {
        relPath: normalizedRelPath,
        frontmatter: parsed.frontmatter,
        body: parsed.body,
        bytes: new TextEncoder().encode(content).byteLength,
        mtimeMs: Number(stat.mtimeNs) / 1e6
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`Failed to parse frontmatter for "${normalizedRelPath}": ${message}`);
      return {
        relPath: normalizedRelPath,
        frontmatter: {},
        body: content,
        bytes: new TextEncoder().encode(content).byteLength,
        mtimeMs: Number(stat.mtimeNs) / 1e6
      };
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
export async function collectMarkdownRelPaths(
  root: MemoryRoot,
  startRelPath = "",
  runtime: MemoryRuntime = {}
): Promise<string[]> {
  const normalizedStartRelPath = startRelPath.length === 0 ? "" : assertSafeRelPath(startRelPath);
  await assertMemoryRootIsNotSymlink(root, runtime);
  if (normalizedStartRelPath.length > 0) {
    await assertNoSymlinkSegments(root, normalizedStartRelPath, runtime);
  } else {
    await assertNoSymlinkSegments(root, MEMORY_PAGES_DIR_RELPATH, runtime);
  }
  const relPaths: string[] = [];
  await collectMarkdownRelPathsInto(root, normalizedStartRelPath, relPaths, runtime);
  return relPaths.sort((left, right) => left.localeCompare(right));
}
async function collectMarkdownRelPathsInto(
  root: MemoryRoot,
  currentRelPath: string,
  relPaths: string[],
  runtime: MemoryRuntime = {}
): Promise<void> {
  const owned = runtime.fs === undefined;
  const fs = runtime.fs ?? (await openDefaultFileSystem("/"));
  runtime = { ...runtime, fs };
  let failed = false;
  try {
    const absPath = path.join(root, currentRelPath);
    let entryNames: string[];
    try {
      entryNames = await readFuseDirectory(fs, absPath, { signal: runtime.signal }).then(
        (entries) =>
          entries.map((entry) =>
            new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(entry.name)
          )
      );
    } catch (error) {
      if (isMissing(error)) {
        return;
      }
      throw error;
    }
    for (const entryName of entryNames.sort((left, right) => left.localeCompare(right))) {
      const entryRelPath =
        currentRelPath.length === 0 ? entryName : path.join(currentRelPath, entryName);
      const entryAbsPath = path.join(root, entryRelPath);
      const entryStat = await statFusePath(fs, entryAbsPath, {
        signal: runtime.signal,
        followFinal: false
      });
      if (entryStat.type === "symlink") {
        continue;
      }
      if (entryStat.type === "directory") {
        if (entryName === MEMORY_CACHE_DIR_RELPATH) {
          continue;
        }
        await collectMarkdownRelPathsInto(root, entryRelPath, relPaths, runtime);
        continue;
      }
      if (!(entryStat.type === "file")) {
        continue;
      }
      if (!isMarkdownPath(entryRelPath)) {
        console.warn(`Skipping non-markdown memory file "${entryRelPath}".`);
        continue;
      }
      relPaths.push(entryRelPath);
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
function assertMarkdownRelPath(relPath: string): string {
  const normalizedRelPath = assertSafeRelPath(relPath);
  if (!isMarkdownPath(normalizedRelPath)) {
    throw new Error(`Expected a markdown path, received "${relPath}".`);
  }
  return normalizedRelPath;
}
function isMarkdownPath(relPath: string): boolean {
  return path.extname(relPath).toLowerCase() === ".md";
}
function isMissing(error: unknown): boolean {
  return hasOwnErrorCode(error, "ENOENT");
}
