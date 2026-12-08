import { FsError, resolveFusePath, type FuseEntry, type FuseFileSystem, type ResolveFusePathOptions } from "@poe-code/safe-fs/runtime-core";

/** Both entries must belong to the same filesystem view and remain retained. */
export async function compareCopyIdentity(fs: FuseFileSystem, left: FuseEntry | undefined, right: FuseEntry | undefined,
  options: ResolveFusePathOptions = {}): Promise<"same" | "distinct" | "unknown"> {
  options.signal?.throwIfAborted();
  if (!left || !right) return "unknown";
  const compare = fs.sameInode;
  options.signal?.throwIfAborted();
  const same = compare ? await compare.call(fs, left.ino, right.ino, options) : left.ino === right.ino ? true : undefined;
  options.signal?.throwIfAborted();
  if (same !== undefined && typeof same !== "boolean") throw new FsError("EIO", { message: "invalid native inode comparison" });
  return same === undefined ? "unknown" : same ? "same" : "distinct";
}

/** Observe both names while their inode tokens are retained. A comparison is
 * not a publication guard; callers must retain their own mutation authority. */
export async function compareObservedEntries(
  fs: FuseFileSystem, path: string, peer: FuseFileSystem, peerPath: string,
  options: ResolveFusePathOptions = {},
): Promise<"same" | "distinct" | "unknown"> {
  options.signal?.throwIfAborted();
  if (fs !== peer) return "unknown";
  const left = await resolveFusePath(fs, path, options);
  try {
    const right = await resolveFusePath(peer, peerPath, options);
    try { return await compareCopyIdentity(fs, left, right, options); }
    finally { await right.forget(); }
  } finally { await left.forget(); }
}
