import {statFusePath, realpathFusePath} from "@poe-code/safe-fs/core";
import type { FuseFileSystem } from "@poe-code/safe-fs/core";
import { CancellationError, InvalidContainerError } from "./archive.js";
import type { DocumentBudget } from "./budget.js";

/** Preflight the complete declared VFS inventory before any payload acquisition. */
export async function admitPackingFiles(
  files: readonly { readonly path: string; readonly bytes: number }[],
  context: { readonly filesystem: FuseFileSystem; readonly signal: AbortSignal; readonly budget: DocumentBudget }
): Promise<void> {
  const { filesystem: fs, signal, budget } = context;
  const directories = new Set<string>();
  for (const { path, bytes } of files) {
    try {
      if (signal.aborted) throw new CancellationError("Archive packing cancelled.", { cause: signal.reason });
      await budget.checkpoint(1);
      let parent = "";
      for (const segment of path.split("/").slice(1, -1)) {
        parent += "/" + segment;
        if (directories.has(parent)) continue;
        const stat = await statFusePath(fs, parent, { signal, followFinal: false });
        if (stat.type !== "directory" || await realpathFusePath(fs, parent, { signal }) !== parent) throw new InvalidContainerError("Inventory VFS ancestors must be canonical directories.");
        directories.add(parent);
      }
      const stat = await statFusePath(fs, path, { signal, followFinal: false });
      if (stat.type !== "file" || await realpathFusePath(fs, path, { signal }) !== path) throw new InvalidContainerError("Inventory payloads must be canonical regular files.");
      signal.throwIfAborted();
      if (stat.size !== BigInt(bytes)) throw new InvalidContainerError("Inventory payload byte length mismatch.");
    } catch (error) {
      if (signal.aborted) throw new CancellationError("Archive packing cancelled.", { cause: signal.reason });
      throw error;
    }
  }
}
