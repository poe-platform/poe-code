export * from "./contracts/errors.js";
export * from "./contracts/filesystem.js";
export * from "./contracts/io.js";
export { compareIdentity, compareFileVersion } from "./fs/mount/identity.js";
export { openFileDescriptor } from "./fs/descriptor.js";
export type { DescriptorBackend, DescriptorOpenOptions } from "./fs/descriptor.js";
export {
  assertPathWithin, isPathWithin, normalizePath, relativePath, resolvePath, validatePath
} from "./contracts/virtual-path.js";
export { basename, dirname, extname, isAbsolutePath, joinPath, posixPath } from "./contracts/portable-path.js";
export type { MemoryFileSystemLimits, MemoryFileSystemOptions } from "./fs/memory/limits.js";

export * from "./contracts/fuse.js";
export { resolveFusePublicationTarget, resolveFusePath, readlinkFusePath, realpathFusePath, statFusePath, accessFusePath, openFuseFile, writeFuseFile, readFuseFile, readFuseFileStream, iterateFuseDirectory, readFuseDirectory } from "./fs/fuse-runtime.js";
export type { OpenFuseFileOptions, FusePublicationTarget } from "./fs/fuse-runtime.js";
export { createDeviceFuseFileSystem, type FuseDescriptorSource } from "./fs/devices/fuse.js";
export { scopeFuseFileSystem } from "./fs/fuse-scoped.js";
export { compareFuseInodes, registerFuseIdentity } from "./fs/fuse-identity.js";
export { getFuseRuntimeIdentity } from "./fs/fuse-runtime-identity.js";
export { resolveFuseParent, mkdirFusePath, rmdirFusePath, removeFusePath, renameFusePath, linkFusePath, symlinkFusePath, setattrFusePath } from "./fs/fuse-path-mutations.js";

export { createMountFuseFileSystem } from "./fs/mount/fuse.js";

export { rootFuseFileSystem } from "./fs/fuse-rooted.js";
