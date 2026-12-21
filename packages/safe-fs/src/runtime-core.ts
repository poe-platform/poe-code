export * from "./contracts/errors.js";
export * from "./contracts/filesystem.js";
export * from "./contracts/io.js";
export {
  assertPathWithin, isPathWithin, normalizePath, relativePath, resolvePath, validatePath
} from "./contracts/virtual-path.js";
export type { PathLimits } from "./contracts/virtual-path.js";
export { basename, dirname, extname, isAbsolutePath, joinPath, posixPath } from "./contracts/portable-path.js";
export type { MemoryFileSystemLimits, MemoryFileSystemOptions } from "./fs/memory/limits.js";

export * from "./contracts/fuse.js";
export { resolveFusePublicationTarget, resolveFusePath, readlinkFusePath, realpathFusePath, statFusePath, statFuseChildren, accessFusePath, openFuseFile, writeFuseFile, readFuseFile, readFuseFileStream, iterateFuseDirectory, readFuseDirectory } from "./fs/fuse-runtime.js";
export type { OpenFuseFileOptions, FusePublicationTarget } from "./fs/fuse-runtime.js";
export { createDeviceFuseFileSystem, createProjectedFuseFileSystem, type FuseDescriptorSource, type FuseDirectoryProjection } from "./fs/devices/fuse.js";
export { scopeFuseFileSystem } from "./fs/fuse-scoped.js";
export { compareFuseInodes, registerFuseIdentity, resolveFuseIdentity } from "./fs/fuse-identity.js";
export { getFuseRuntimeIdentity } from "./fs/fuse-runtime-identity.js";
export { resolveFuseParent, mkdirFusePath, rmdirFusePath, removeFusePath, renameFusePath, linkFusePath, symlinkFusePath, setattrFusePath } from "./fs/fuse-path-mutations.js";

export { createMountFuseFileSystem } from "./fs/mount/fuse.js";

export { rootFuseFileSystem } from "./fs/fuse-rooted.js";

export { readFuseTree, type FuseTreeNode } from "./fs/fuse-tree.js";
