import { resolveFusePath, type FuseEntry, type FuseFileSystem, type ResolveFusePathOptions } from "@poe-code/safe-fs/runtime-core";

/** Both entries must belong to the same filesystem view and remain retained. */
export function compareCopyIdentity(left: FuseEntry | undefined, right: FuseEntry | undefined): "same" | "distinct" | "unknown" {
  if (!left || !right) return "unknown";
  return left.ino === right.ino ? "same" : "distinct";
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
    try { return compareCopyIdentity(left, right); }
    finally { await right.forget(); }
  } finally { await left.forget(); }
}
