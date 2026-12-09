import type { ObjectFileType } from "./object.js";


export type FileType = "file" | "directory" | "symlink" | "character";

export interface DirectoryEntry {
  readonly name: string;
  readonly type: ObjectFileType;
}

export interface FsOptions {
  readonly removal?: import("./fuse.js").FuseRemovalContext;
  /** Optional virtual device path traversal quotas; disabled by default. */
  readonly pathLimits?: import("./virtual-path.js").PathLimits;
  readonly signal?: AbortSignal;
}

export interface RenameOptions extends FsOptions {
  readonly noReplace?: boolean;
}

export interface ReadFileOptions extends FsOptions {
  /** Nonnegative safe-integer byte cap; Infinity adds no per-read cap. */
  readonly maxBytes?: number;
}

export interface ReadDirectoryOptions extends FsOptions {
  /**
   * Optional per-listing entry admission limit, a nonnegative safe integer or Infinity.
   * Zero permits an empty listing; overflow rejects with EFBIG, never truncates.
   * Omission or Infinity preserves the adapter's existing limits and ordering. Composed
   * adapters may conservatively count distinct candidates before visibility
   * filtering. This is not a global traversal, host-allocation or work quota.
   */
  readonly maxEntries?: number;
}

export interface WriteFileOptions extends FsOptions {
  readonly flag?: "w" | "wx" | "a" | "ax";
  readonly mode?: number;
}

export interface AppendFileOptions extends FsOptions {
  readonly mode?: number;
}

export interface MkdirOptions extends FsOptions {
  /** Apply mode exactly to new entries, without an additional host umask. */
  readonly exactMode?: boolean;
  readonly recursive?: boolean;
  readonly mode?: number;
}

export interface RemoveOptions extends FsOptions {
  readonly recursive?: boolean;
  readonly force?: boolean;
}

export interface CopyFileOptions extends FsOptions {
  readonly exclusive?: boolean;
}

export interface ReadStreamOptions extends FsOptions {
  readonly start?: number;
  readonly endExclusive?: number;
  readonly chunkSize?: number;
}

export const ACCESS_MODES = Object.freeze({ F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1 });
