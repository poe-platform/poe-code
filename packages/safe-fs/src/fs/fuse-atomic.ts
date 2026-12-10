import type { FuseFileSystem, FuseInode, FuseStat } from "../contracts/fuse.js";
import type { FsOptions } from "../contracts/filesystem.js";

/** Internal synchronous observation used only by backends with atomic mutation boundaries. */
export const fuseCommitGuard = Symbol("retained FUSE commit guard");
/** Internal accounting traversal; never authorizes file reads or mutations. */
export const fuseQuotaCensus = Symbol("FUSE quota census");
export interface FuseAtomicInspection {
  getattr(ino: FuseInode): FuseStat;
  lookup(parent: FuseInode, name: Uint8Array): FuseStat | undefined;
  matches(parent: FuseInode, name: Uint8Array, ino: FuseInode): boolean;
  /** Fresh synchronous namespace accounting, including unlinked queried inodes.
   * Counts name occurrences using backing identity, without retaining new inodes.
   * Accounts all stored bytes regardless of directory read/search permissions.
   * Decline before observation when decorated traversal requires the ordinary path. */
  census?(inodes: readonly FuseInode[], limits: { maxEntries: number; maxDepth: number }, options: FsOptions): {
    total: bigint;
    entries: ReadonlyMap<FuseInode, { size: bigint; count: bigint }>;
  } | undefined;
}
export const fuseAtomicInspections = new WeakMap<FuseFileSystem, FuseAtomicInspection>();
