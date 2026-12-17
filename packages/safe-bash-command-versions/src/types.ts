import type { CommandContext } from "safe-bash-contracts";

export interface VersionChange {
  readonly action: "A" | "M" | "D" | "R";
  readonly path: string;
}

export interface VersionLogEntry {
  readonly revision: number;
  readonly date: string;
  readonly author?: string;
  readonly message?: string;
  readonly changes?: readonly VersionChange[];
}

export interface VersionInfo {
  readonly path: string;
  readonly kind: "file" | "directory";
  readonly revision: number;
  readonly date: string;
  readonly size?: number;
  /** Opaque identity AND content generation used by restore's atomic guard. */
  readonly currentVersion: string;
}

export interface VersionsLogOptions {
  readonly limit: number;
  readonly verbose: boolean;
  /** Exclusive upper bound; used to find the preceding, possibly sparse revision. */
  readonly beforeRevision?: number;
  readonly maxOutputBytes: number;
}

/** Paths are absolute. Backends must enforce authorization, cancellation and
 * supplied bounds before allocating or fetching data. Historical revisions are
 * immutable. Directory log includes descendant changes in descending revision
 * order, once per revision; file log contains only changes to that file.
 * Historical revision numbers are exact IDs from that file's log, not global
 * as-of timestamps: reject IDs absent from the file's history, even between two
 * of its revisions. Missing paths/revisions throw; never return current data. */
export interface VersionsBackend {
  log(path: string, options: VersionsLogOptions, context: CommandContext): AsyncIterable<VersionLogEntry>;
  info(path: string, context: CommandContext): Promise<VersionInfo>;
  /** undefined selects current content; numeric revisions select historical content. */
  read(path: string, revision: number | undefined, maxBytes: number, context: CommandContext): Promise<Uint8Array>;
  /** Atomically compare an existing file's identity/content generation with
   * expectedVersion and replace with the exact historical revision, creating a
   * new revision. Never recreate a missing file. Reject stale
   * tokens, including delete/recreate races; never implement as check then write.
   * Enforce maxBytes before loading/restoring content. */
  restore(path: string, revision: number, expectedVersion: string, maxBytes: number, context: CommandContext): Promise<void>;
}

export interface VersionsLimits {
  readonly maxEntries: number;
  readonly maxInputBytes: number;
  readonly maxOutputBytes: number;
  readonly maxLines: number;
  readonly maxWork: number;
  readonly maxMatrixCells: number;
}

export interface VersionsCommandsOptions {
  readonly backend?: VersionsBackend;
  readonly replace?: boolean;
  readonly limits?: Partial<VersionsLimits>;
}
