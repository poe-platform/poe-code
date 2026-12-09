import type { FileSystemAdapterDescriptor } from "../config.js";
import { normalizeMemoryFileSystemLimits } from "../fs/memory/limits.js";

export function createMemoryFileSystemAdapter(
  create: FileSystemAdapterDescriptor["create"]
): FileSystemAdapterDescriptor {
  return {
    validateOptions: normalizeMemoryFileSystemLimits,
    create
  };
}
