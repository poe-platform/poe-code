import type { FsOptions } from "./filesystem.js";
import type { PathLimits } from "./virtual-path.js";
import type { ByteSource } from "./io.js";
import type { BytePath, ExactFileStat, ObjectFileType, ObjectMetadata, SpecialFileType } from "./object.js";

export interface FuseOpenOptions extends FsOptions {
  readonly access?: "read" | "write" | "readwrite";
  readonly special?: SpecialFileType;
}

export interface FuseCreateOptions extends FsOptions {
  readonly flag: "w" | "wx" | "a" | "ax";
  readonly access?: "read" | "write" | "readwrite";
  readonly mode?: number;
}

export interface FuseAttributes extends ObjectMetadata {
  readonly size?: bigint;
}

/** Qualified identity, owned by one filesystem instance and valid while retained. */
declare const inodeBrand: unique symbol;
declare const fileHandleBrand: unique symbol;
declare const directoryHandleBrand: unique symbol;
export type FuseInode = { readonly [inodeBrand]: true };
export type FuseFileHandle = { readonly [fileHandleBrand]: true };
export type FuseDirectoryHandle = { readonly [directoryHandleBrand]: true };
declare const revisionBrand: unique symbol;
/** Backend-qualified comparison receipt, never an identity or pathname. */
export type FuseRevision = { readonly [revisionBrand]: true };
export interface FuseStat extends ExactFileStat {
  readonly revision?: FuseRevision;
}

export interface FuseCreatedEntry extends FuseEntry {
  readonly fh: FuseFileHandle;
  readonly creation: "created" | "opened" | "truncated";
}

export interface FusePublicationOptions extends FsOptions {
  /** null requires absence. A stale or foreign receipt rejects EAGAIN. */
  readonly expected: FuseRevision | null;
  readonly maxBytes?: number;
  readonly mode?: number;
}

export interface FuseDirectoryEntry {
  readonly name: Uint8Array;
  readonly type: ObjectFileType;
  /** Opaque unsigned 64-bit continuation cookie for this directory handle. */
  readonly nextOffset: bigint;
}

export interface FuseDirectoryPage {
  readonly entries: readonly FuseDirectoryEntry[];
  readonly eof: boolean;
}

export interface FuseEntry {
  readonly ino: FuseInode;
  readonly attr: FuseStat;
  /** Borrowed root of this entry's symlink traversal domain, qualified by this
   * filesystem view and valid while the entry is retained. Every entry in the
   * domain, including aliases and its root, carries the same token. The root is
   * an ancestor in the retained walk or lies above a narrower traversal root.
   * Nested views preserve the narrower domain and qualify its token. Following
   * an annotated symlink confines the entire remaining walk to this domain;
   * absolute targets restart here, subject to the caller's narrower root.
   * This annotation acquires no additional lookup reference for the caller.
   */
  readonly boundary?: FuseInode;
}

/** Native inode operations. Lookup references and open handles are independent.
 * root is retained until destroy by this filesystem instance. Every successful
 * lookup acquires one reference, including aliases; forget releases exactly count.
 * Names are one component of owned Unix bytes, not paths; empty, slash, NUL,
 * dot and dotdot components reject EINVAL. Backends do not retain mutable name
 * views across asynchronous work. Methods do not follow
 * symlinks; pathname traversal belongs to the shared runtime.
 */
export interface FuseFileSystem {
  readonly root: FuseInode;
  readonly pathLimits?: PathLimits | undefined;
  /** Close new admissions synchronously, then drain admitted operations and retire
   * every reference, handle and root owned by this instance. Repeated calls return
   * the same completion, including failure. Attempt all retirements; report the
   * first cleanup failure without replacing an operation's primary failure.
   * Report suppressed internal cleanup failures, not failures already delivered
   * by caller-requested forget, release or releasedir.
   * Borrowed views retire their acquisitions, never destroy a shared backing core.
   * After closing begins, all other methods reject EBADF, including forget/release;
   * completed destruction cannot be reopened by accessing root or the parent view.
   */
  destroy(): Promise<void>;
  lookup(parent: FuseInode, name: Uint8Array, options?: FsOptions): Promise<FuseEntry>;
  /** Ownership transfers on admitted cleanup. Rejection need not mean no effect;
   * callers must not restore counts or blindly replay cleanup after an error.
   * The backend owns settlement, including ambiguous remote acknowledgements. */
  forget(ino: FuseInode, count: number): Promise<void>;
  /** POSIX F_OK=0, R_OK=4, W_OK=2, X_OK=1, checked against current authority. */
  access(ino: FuseInode, mask: number, options?: FsOptions): Promise<void>;
  getattr(ino: FuseInode, fh?: FuseFileHandle, options?: FsOptions): Promise<FuseStat>;
  open(ino: FuseInode, options?: FuseOpenOptions): Promise<FuseFileHandle>;
  read(ino: FuseInode, fh: FuseFileHandle, offset: bigint, size: number, options?: FsOptions): Promise<Uint8Array>;
  /** Optional mutations operate on retained authority only. Absence means
   * ENOTSUP, never permission to fall back to the inode's former pathname.
   * Open access is captured by the handle; offsets are signed off_t values.
   * Writes report actual settled progress, including after cancellation. */
  write?(ino: FuseInode, fh: FuseFileHandle, offset: bigint, bytes: Uint8Array, options?: FsOptions): Promise<number>;
  /** Select EOF and append in one backend operation, without stat/write emulation. */
  append?(ino: FuseInode, fh: FuseFileHandle, bytes: Uint8Array, options?: FsOptions): Promise<number>;
  /** Validate all fields before applying changes. A supplied handle must belong
   * to ino; resizing requires its captured write access. Without a handle,
   * validate current inode authority. Unsupported fields reject ENOTSUP. */
  setattr?(ino: FuseInode, changes: FuseAttributes, fh?: FuseFileHandle, options?: FsOptions): Promise<FuseStat>;
  /** Flush settles buffered publication; fsync additionally requests storage
   * synchronization (dataOnly omits optional metadata synchronization). */
  flush?(ino: FuseInode, fh: FuseFileHandle, options?: FsOptions): Promise<void>;
  fsync?(ino: FuseInode, fh: FuseFileHandle, dataOnly: boolean, options?: FsOptions): Promise<void>;
  /** Successful entry-returning mutations acquire one lookup reference. Create
   * also acquires an independent open handle. Final symlinks are never followed. */
  create?(parent: FuseInode, name: Uint8Array, options: FuseCreateOptions): Promise<FuseCreatedEntry>;
  mkdir?(parent: FuseInode, name: Uint8Array, mode: number, options?: FsOptions): Promise<FuseEntry>;
  unlink?(parent: FuseInode, name: Uint8Array, options?: FsOptions): Promise<void>;
  rmdir?(parent: FuseInode, name: Uint8Array, options?: FsOptions): Promise<void>;
  rename?(parent: FuseInode, name: Uint8Array, destination: FuseInode, newName: Uint8Array, options?: FsOptions & { readonly noReplace?: boolean }): Promise<void>;
  link?(ino: FuseInode, parent: FuseInode, name: Uint8Array, options?: FsOptions): Promise<FuseEntry>;
  symlink?(parent: FuseInode, name: Uint8Array, target: Uint8Array, options?: FsOptions): Promise<FuseEntry>;
  /** Consume source privately with backpressure, then compare the current entry
   * revision and publish atomically in the retained parent. Conflicts and source
   * failures leave the namespace unchanged. Never emulate with lookup/write.
   * Iteration is acquired only after admission; unstarted producer resources
   * remain caller-owned when validation or policy refuses the operation.
   * Existing handles keep their original inode and bytes after replacement.
   * Return the committed receipt even if cancellation arrives after commit. */
  publish?(parent: FuseInode, name: Uint8Array, source: ByteSource, options: FusePublicationOptions): Promise<FuseEntry>;
  /** Same ownership-transfer and failure semantics as forget. */
  release(ino: FuseInode, fh: FuseFileHandle): Promise<void>;
  readlink(ino: FuseInode, options?: FsOptions): Promise<Uint8Array>;
  /** Acquire directory read authority and an independent inode pin. */
  opendir(ino: FuseInode, options?: FsOptions): Promise<FuseDirectoryHandle>;
  /** maxEntries is a nonnegative safe integer page bound. Cookies are u64 values;
   * zero rewinds. Callers use zero or a cookie previously returned on this live
   * handle; issued nonzero cookies may be revisited. Detecting foreign cookies
   * that are syntactically valid is not required.
   * Zero validates the live inode/handle, current authority/generation and cookie
   * without advancing any cursor or continuation state, returning entries:[] and
   * eof:false. Captured Unix directory read permissions remain captured.
   * For positive bounds, nonempty pages carry nonzero continuation cookies and an
   * empty page is EOF.
   * Names are owned byte components excluding dot/dotdot; no lookup references
   * are acquired. Without namespace mutation, a cookie's continuation order is
   * repeatable and independent of the page bound. Under mutation, live ordinal
   * continuations may shift, omit or repeat entries; no original physical suffix
   * is promised. Order and concurrent namespace visibility are backend-defined.
   * A backend whose cookies are invalidated by mutation rejects EAGAIN; reopen
   * to restart. Memory invalidates the whole handle, including offset zero.
   * No snapshot or monotonic cookie ordering is implied.
   */
  readdir(ino: FuseInode, dh: FuseDirectoryHandle, offset: bigint, maxEntries: number, options?: FsOptions): Promise<FuseDirectoryPage>;
  /** Drain admitted reads and retire the directory pin. Same ownership-transfer
   * and failure semantics as release. */
  releasedir(ino: FuseInode, dh: FuseDirectoryHandle): Promise<void>;
}

export interface ResolvedFusePath extends FuseEntry {
  /** Owned absolute byte spelling observed during this retained lookup walk,
   * relative to the traversal root. Symlinks and dotdot are already expanded.
   * Renames may stale this name; authority remains the retained inode.
   */
  readonly canonicalPath: BytePath;
  /** Releases all lookup references acquired during traversal, once. */
  forget(): Promise<void>;
}

export interface ResolveFusePathOptions extends FsOptions {
  readonly followFinal?: boolean;
  /** Borrowed retained directory defining the traversal boundary. */
  readonly root?: FuseInode;
}

export type FusePath = string | BytePath;
