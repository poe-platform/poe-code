import type { FuseFileSystem, FuseInode, FuseStat } from "../contracts/fuse.js";

/** Internal synchronous observation used only by backends with atomic mutation boundaries. */
export const fuseCommitGuard = Symbol("retained FUSE commit guard");
export interface FuseAtomicInspection {
  getattr(ino: FuseInode): FuseStat;
  lookup(parent: FuseInode, name: Uint8Array): FuseStat | undefined;
  matches(parent: FuseInode, name: Uint8Array, ino: FuseInode): boolean;
}
export const fuseAtomicInspections = new WeakMap<FuseFileSystem, FuseAtomicInspection>();
