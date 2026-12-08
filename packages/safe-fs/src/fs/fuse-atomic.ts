import type { FuseFileSystem, FuseInode, FuseStat } from "../contracts/fuse.js";

/** Internal synchronous observation for atomic stores. Explicit trusted-host
 * mutations may check it before dispatch under external isolation; that does
 * not grant the native backend an atomic inspection or atomic commit. */
export const fuseCommitGuard = Symbol("retained FUSE commit guard");
export interface FuseAtomicInspection {
  getattr(ino: FuseInode): FuseStat;
  lookup(parent: FuseInode, name: Uint8Array): FuseStat | undefined;
  matches(parent: FuseInode, name: Uint8Array, ino: FuseInode): boolean;
}
export const fuseAtomicInspections = new WeakMap<FuseFileSystem, FuseAtomicInspection>();
