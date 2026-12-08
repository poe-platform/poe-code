import type { FuseFileSystem } from "../contracts/fuse.js";

const owners = new WeakMap<FuseFileSystem, object>();

/** Opaque command-state owner, preserved by invocation and device views.
 * It grants no filesystem access and proves no inode identity. */
export function getFuseRuntimeIdentity(fs: FuseFileSystem): object {
  let owner = owners.get(fs);
  if (!owner) { owner = {}; owners.set(fs, owner); }
  return owner;
}

export function inheritFuseRuntimeIdentity(view: FuseFileSystem, backing: FuseFileSystem): void {
  owners.set(view, getFuseRuntimeIdentity(backing));
}
