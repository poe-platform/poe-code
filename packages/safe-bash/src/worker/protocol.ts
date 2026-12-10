export type WorkerMessage =
  | { kind: "call"; id: number; operation: string; args: unknown[]; signalScope?: number }
  | { kind: "cancel"; signalScope: number }
  | { kind: "release"; signalScope: number }
  | { kind: "reply"; id: number; value?: unknown; failed?: boolean; error?: unknown }
  | { kind: "source-call"; id: number; source: number; operation: "next" | "return" }
  | { kind: "source-reply"; id: number; value?: IteratorResult<Uint8Array>; failed?: boolean; error?: unknown }
  | { kind: "ready"; commands: readonly string[] }
  | { kind: "start" }
  | { kind: "signal"; number: number }
  | { kind: "result"; exitCode: number }
  | { kind: "failure"; message: string };

export interface WorkerModule {
  /** Explicit trusted module; arbitrary host closures cannot be moved into a worker. */
  readonly specifier: string;
  readonly exportName: string;
  readonly options?: unknown;
}
// Options retain their native positional slot, including omitted handles.
export const filesystemOptionsIndex = {
  sameInode: 2,
  destroy: -1, lookup: 2, forget: -1, access: 2, getattr: 2, getpath: 1,
  open: 1, fileInfo: 2, seekEnd: 2, probeRead: 2, read: 4, write: 4,
  append: 3, setattr: 3, flush: 2, fsync: 3, create: 2,
  createAnonymous: 2, mkdir: 3, unlink: 2, rmdir: 2, removeTree: 2,
  prepareTreeCleanup: 3, checkEntries: 0, checkTreeCleanup: 2,
  trashPut: 2, trashList: 1, trashRestore: 2, rename: 4, link: 3,
  symlink: 3, publish: 3, publishSymlink: 3, release: -1,
  readlink: 1, confirmFollow: 1, opendir: 1, readdir: 4, fsyncdir: 3, releasedir: -1,
} as const;
