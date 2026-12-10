import type { FuseFileSystem } from "../../contracts/fuse.js";
import { type MemoryFileSystemOptions } from "./limits.js";
import { MemoryStore } from "./store.js";

export { defaultMemoryFileSystemLimits, type MemoryFileSystemLimits, type MemoryFileSystemOptions } from "./limits.js";

export function createMemoryFuseFileSystem(options: MemoryFileSystemOptions = {}): FuseFileSystem { return new MemoryStore(options).createFuseFileSystem(); }
