import { readFuseFile } from "@poe-platform/safe-fs/runtime-core";
import type { MemoryRuntime } from "./filesystem.js";
import { openDefaultFileSystem } from "#memory-platform";
import { posixPath as path } from "@poe-platform/safe-fs/runtime-core";
import { collectMarkdownRelPaths } from "./pages.js";
import { assertNoSymlinkSegments, MEMORY_PAGES_DIR_RELPATH } from "./paths.js";
import type { MemoryRoot, SearchHit } from "./types.js";
export async function searchMemory(
  root: MemoryRoot,
  query: string,
  runtime: MemoryRuntime = {}
): Promise<SearchHit[]> {
  const owned = runtime.fs === undefined;
  const fs = runtime.fs ?? (await openDefaultFileSystem("/"));
  runtime = { ...runtime, fs };
  let failed = false;
  try {
    const normalizedQuery = query.trim();
    if (normalizedQuery.length === 0) {
      throw new Error("Search query cannot be empty.");
    }
    const relPaths = await collectMarkdownRelPaths(root, MEMORY_PAGES_DIR_RELPATH, runtime);
    const hits: SearchHit[] = [];
    for (const relPath of relPaths) {
      await assertNoSymlinkSegments(root, relPath, runtime);
      const content = await readFuseFile(fs, path.join(root, relPath), {
        signal: runtime.signal
      }).then((bytes) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes));
      if (content.length === 0) {
        continue;
      }
      const lines = content.replaceAll("\r\n", "\n").split("\n");
      for (const [index, line] of lines.entries()) {
        if (!line.includes(normalizedQuery)) {
          continue;
        }
        hits.push({
          relPath,
          lineNumber: index + 1,
          line
        });
      }
    }
    return hits;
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
