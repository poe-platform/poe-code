import { createReadOnlyFuseFileSystem, type FuseFileSystem, type FsOptions } from "@poe-code/safe-fs";
import { compareFuseInodes, resolveFusePath } from "@poe-code/safe-fs/runtime-core";

export async function compareEntries(filesystem: FuseFileSystem, path: string, peer: FuseFileSystem, peerPath: string, options: FsOptions = {}) {
  const view = createReadOnlyFuseFileSystem(filesystem);
  try {
    const left = await resolveFusePath(view, path, options);
    try {
      const right = await resolveFusePath(peer, peerPath, options);
      try {
        const same = await compareFuseInodes(view, left.ino, peer, right.ino, options);
        return same === undefined ? "unknown" : same ? "same" : "distinct";
      } finally { await right.forget(); }
    } finally { await left.forget(); }
  } finally { await view.destroy(); }
}
