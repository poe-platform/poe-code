import type { FuseFileSystem, FuseInode, FuseStat } from "../contracts/fuse.js";
import type { FsOptions } from "../contracts/filesystem.js";

/** Internal synchronous observation used only by backends with atomic mutation boundaries. */
export const fuseCommitGuard = Symbol("retained FUSE commit guard");
/** Internal accounting traversal; never authorizes file reads or mutations. */
export const fuseQuotaCensus = Symbol("FUSE quota census");
/** Copy-up admission includes a quota scan before publication or before resize. */
export const fuseCopyUpCensus = Symbol("FUSE copy-up census");
export interface FuseAtomicInspection {
  getattr(ino: FuseInode): FuseStat;
  /** Mutation-only emptiness check; does not require child read permission. */
  hasChildren?(ino: FuseInode, visible: (name: string) => boolean): boolean;
  lookup(parent: FuseInode, name: Uint8Array): FuseStat | undefined;
  matches(parent: FuseInode, name: Uint8Array, ino: FuseInode): boolean;
}
export const fuseAtomicInspections = new WeakMap<FuseFileSystem, FuseAtomicInspection>();

export type FuseCensusDirectories = ReadonlyMap<string, FuseCensusDirectories>;

/** Accounting is independent of mutation guards: an overlay can account a view
 * without promising synchronous publication of that view. */
export interface FuseCensus {
  total: bigint;
  entries: ReadonlyMap<FuseInode, { size: bigint; count: bigint }>;
  operations: number;
  names: number;
  aliases: number;
  /** Retained non-directory inodes with no visible name. */
  orphans: number;
  overlayPages: number;
  pages: number;
  /** Fresh directory names relative to the root, excluding files and symlinks. */
  directories?: FuseCensusDirectories;
  /** One ordinary scan operation, including every enclosing caller scope. */
  charge?: () => void;
}
export interface FuseCensusAdmission {
  target: FuseInode;
  directory: boolean;
  metadata: ReadonlyMap<FuseInode, number>;
}
/** Fresh synchronous namespace accounting, including queried unlinked inodes.
 * Counts name occurrences by backing identity without acquiring inode leases;
 * directory permissions cannot hide stored bytes from quota admission. */
export type FuseCensusReader = (inodes: readonly FuseInode[], limits: { maxEntries: number; maxDepth: number },
  options: FsOptions, admission?: FuseCensusAdmission) => FuseCensus | undefined;
export const fuseQuotaCensuses = new WeakMap<FuseFileSystem, FuseCensusReader>();

/** A decorated traversal must retain its ordinary dispatch and refusal behavior. */
export function registerFuseCensus(core: FuseFileSystem, census: FuseCensusReader): void {
  const traversal = ["lookup", "getattr", "opendir", "readdir", "releasedir", "forget", "sameInode"] as const;
  const original = traversal.map(method => core[method]);
  fuseQuotaCensuses.set(core, (...args) => {
    if (traversal.some((method, index) => core[method] !== original[index])) return undefined;
    return census(...args);
  });
}
