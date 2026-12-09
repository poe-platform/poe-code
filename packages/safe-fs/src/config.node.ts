import { extendAdapterRegistry } from "./config/registry.js";
import type { FileSystemAdapterRegistry } from "./config.js";
import { createMemoryFileSystemAdapter } from "./config/memory.js";
import { createRealFileSystemAdapter } from "./config/real.js";
import { createMemoryFuseFileSystem } from "./fs/memory/index.js";
import { openRealFuseFileSystem } from "./fs/real/fuse.js";

export function createNodeFileSystemAdapterRegistry(
  extensions?: FileSystemAdapterRegistry
): FileSystemAdapterRegistry {
  return extendAdapterRegistry(new Map([
    ["memory", createMemoryFileSystemAdapter(createMemoryFuseFileSystem)],
    ["real", createRealFileSystemAdapter(openRealFuseFileSystem)]
  ]), extensions);
}
