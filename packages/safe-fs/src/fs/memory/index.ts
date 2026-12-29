import type { FuseFileSystem } from "../../contracts/fuse.js";
import { type MemoryFileSystemOptions } from "./limits.js";
import { createReadOnlyFuseFileSystem } from "../readonly/index.js";
import { MemoryStore } from "./store.js";

export { defaultMemoryFileSystemLimits, type MemoryFileSystemLimits, type MemoryFileSystemOptions } from "./limits.js";

/** Optional host admission covers owned file buffers, including retained snapshots.
 * Metadata and caller-owned read results are outside this allocation budget. */
export function createMemoryFuseFileSystem(options: MemoryFileSystemOptions = {}, memoryBudget?: { reserve(bytes: number): () => void }): FuseFileSystem {
  return new MemoryStore(options, undefined, memoryBudget).createFuseFileSystem();
}

/** Borrow trusted immutable buffers without copying or reading their contents.
 * The caller must keep every buffer unchanged for the filesystem's lifetime.
 * Reads return owned bytes; destroy releases references without clearing buffers.
 * Keys are canonical absolute UTF-8 paths; parent directories are created. */
export function createReadOnlyMemoryFuseFileSystem(files: Readonly<Record<string, Uint8Array>>): FuseFileSystem {
  return createReadOnlyFuseFileSystem(new MemoryStore({}, files).createFuseFileSystem());
}
