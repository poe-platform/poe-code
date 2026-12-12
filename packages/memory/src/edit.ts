import {
  mkdirFusePath,
  writeFuseFile,
  readFuseFile,
  removeFusePath
} from "@poe-platform/safe-fs/runtime-core";
import type { MemoryRuntime } from "./filesystem.js";
import { openDefaultFileSystem } from "#memory-platform";
import { posixPath as path } from "@poe-platform/safe-fs/runtime-core";
import { hasOwnErrorCode } from "./errors.js";
import { parseFrontmatter } from "./frontmatter.js";
import { assertNoSymlinkSegments, assertSafeRelPath } from "./paths.js";
import type { MemoryDiff, MemoryRoot, PageFrontmatter } from "./types.js";
import { writePage } from "./write.js";
export type EditPageOptions = {
  reason: string;
  launchEditor: (filePath: string) => Promise<void>;
};
export type EditPageResult = {
  changed: boolean;
  diff?: MemoryDiff;
};
export async function editPage(
  root: MemoryRoot,
  relPath: string,
  opts: EditPageOptions,
  runtime: MemoryRuntime = {}
): Promise<EditPageResult> {
  const owned = runtime.fs === undefined;
  const fs = runtime.fs ?? (await openDefaultFileSystem("/"));
  runtime = { ...runtime, fs };
  let failed = false;
  try {
    const normalizedRelPath = assertSafeRelPath(relPath);
    const pagePath = path.join(root, normalizedRelPath);
    const original = await readIfPresent(pagePath, runtime);
    const tempRoot = path.join(root, ".tmp");
    await assertNoSymlinkSegments(root, ".tmp", runtime);
    await mkdirFusePath(fs, tempRoot, { recursive: true, signal: runtime.signal });
    const tempDir = path.join(tempRoot, "poe-code-memory-edit-") + crypto.randomUUID();
    await mkdirFusePath(fs, tempDir, { signal: runtime.signal });
    const tempPath = path.join(tempDir, path.basename(normalizedRelPath));
    try {
      await writeFuseFile(fs, tempPath, new TextEncoder().encode(original ?? ""), {
        signal: runtime.signal
      });
      await opts.launchEditor(tempPath);
      const edited = await readFuseFile(fs, tempPath, { signal: runtime.signal }).then((bytes) =>
        new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
      );
      if (edited === (original ?? "")) {
        return { changed: false };
      }
      const parsed = parseFrontmatter(edited);
      const diff = await writePage(
        root,
        normalizedRelPath,
        parsed.body,
        {
          frontmatter: parsed.frontmatter as PageFrontmatter,
          reason: opts.reason
        },
        runtime
      );
      return {
        changed: true,
        diff
      };
    } finally {
      await removeFusePath(fs, tempDir, {
        recursive: true,
        force: true
      }).catch(() => undefined);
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
async function readIfPresent(
  filePath: string,
  runtime: MemoryRuntime = {}
): Promise<string | undefined> {
  const owned = runtime.fs === undefined;
  const fs = runtime.fs ?? (await openDefaultFileSystem("/"));
  runtime = { ...runtime, fs };
  let failed = false;
  try {
    try {
      return await readFuseFile(fs, filePath, { signal: runtime.signal }).then((bytes) =>
        new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
      );
    } catch (error) {
      if (hasOwnErrorCode(error, "ENOENT")) {
        return undefined;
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
