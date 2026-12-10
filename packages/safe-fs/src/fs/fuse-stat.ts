import type { FuseStat } from "../contracts/fuse.js";

const optionalFields = [
  "allocatedBytes", "nlink", "mode", "uid", "gid", "atimeNs", "mtimeNs", "ctimeNs",
  "implicitDirectory", "revision", "snapshotRmdir", "conditionalRemoval", "treeRemoval",
  "recursiveRemoval", "treeCleanup", "anonymousFiles", "atomicPublication", "preserveIdentityPublication",
  "identityDomain", "dev", "ino", "changeVersion", "permissions", "rdevMajor", "rdevMinor",
  "ioBlockSize", "preferredIoBlockSize", "birthtimeNs", "filesystemType",
] as const satisfies readonly (keyof FuseStat)[];

// Provider metadata can expose declared fields through accessors or the prototype.
export function copyFuseStat(stat: FuseStat): FuseStat {
  const result = { type: stat.type, size: stat.size };
  for (const key of optionalFields) {
    const value = stat[key];
    if (value !== undefined) Object.assign(result, { [key]: value });
  }
  return result;
}
