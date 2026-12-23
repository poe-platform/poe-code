import { FsError } from "../contracts/errors.js";
import type { FuseSearchCandidates, FuseSearchQuery } from "../contracts/fuse.js";
import type { FsOptions } from "../contracts/filesystem.js";

export function validateSearchQuery(query: FuseSearchQuery): void {
  if (!query || typeof query.text !== "string" || typeof query.caseSensitive !== "boolean"
    || !Number.isSafeInteger(query.limit) || query.limit < 0) throw new FsError("EINVAL");
}

export function validateSearchCandidates(result: FuseSearchCandidates, limit: number, options: FsOptions): void {
  options.signal?.throwIfAborted();
  if (!result || !Array.isArray(result.paths) || result.paths.length > limit || typeof result.complete !== "boolean") {
    throw new FsError("EIO");
  }
  const seen = new Set<string>();
  for (const path of result.paths) {
    options.signal?.throwIfAborted();
    if (!(path instanceof Uint8Array) || !path.length || path.includes(0)) throw new FsError("EIO");
    if (path.length > (options.pathLimits?.maxPathBytes ?? Infinity)) throw new FsError("ENAMETOOLONG");
    let start = 0, components = 0;
    for (let end = 0; end <= path.length; end++) {
      if (end !== path.length && path[end] !== 47) continue;
      const length = end - start;
      if (!length || path[start] === 46 && (length === 1 || length === 2 && path[start + 1] === 46)) {
        throw new FsError("EIO");
      }
      if (++components > (options.pathLimits?.maxPathComponents ?? Infinity)) throw new FsError("ENAMETOOLONG");
      start = end + 1;
    }
    let key = "";
    for (const byte of path) key += String.fromCharCode(byte);
    if (seen.has(key)) throw new FsError("EIO");
    seen.add(key);
  }
}
