import type { FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
export { ACCESS_MODES } from "@poe-code/safe-fs/runtime-core";
export type { FuseFileSystem, FuseStat, FuseEntry, FusePublishedEntry, FuseEntryBinding, FuseRevision, FuseInode, FuseFileHandle, FuseAttributes, FuseAppendResult, OpenFuseFileOptions } from "@poe-code/safe-fs/runtime-core";

export type { ChmodOptions } from "@poe-code/safe-fs/runtime-core";

export type { FileType, DirectoryEntry, FsOptions, RenameOptions, ReadFileOptions, ReadDirectoryOptions, WriteFileOptions, AppendFileOptions, MkdirOptions, RemoveOptions, CopyFileOptions, ReadStreamOptions } from "@poe-code/safe-fs/runtime-core";

export { readFuseFileStream, iterateFuseDirectory } from "@poe-code/safe-fs/runtime-core";
export { openFuseFile, readFuseFile, writeFuseFile, statFusePath, realpathFusePath, readlinkFusePath, accessFusePath, readFuseDirectory, resolveFusePath, resolveFuseParent, mkdirFusePath, removeFusePath, rmdirFusePath, renameFusePath, linkFusePath, symlinkFusePath, setattrFusePath } from "@poe-code/safe-fs/runtime-core";

export type FileSystemFactory = (options: Readonly<Record<string, unknown>>) => FuseFileSystem | Promise<FuseFileSystem>;
