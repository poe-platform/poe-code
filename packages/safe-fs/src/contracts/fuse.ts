import type { FsOptions } from "./filesystem.js";
import type { PathLimits } from "./virtual-path.js";
import type { BytePath, ExactFileStat, ObjectFileType, OpenFileObjectOptions } from "./object.js";

/** Qualified identity, owned by one filesystem instance and valid while retained. */
declare const inodeBrand: unique symbol;
declare const fileHandleBrand: unique symbol;
declare const directoryHandleBrand: unique symbol;
export type FuseInode = { readonly [inodeBrand]: true };
export type FuseFileHandle = { readonly [fileHandleBrand]: true };
export type FuseDirectoryHandle = { readonly [directoryHandleBrand]: true };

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
  readonly attr: ExactFileStat;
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
  getattr(ino: FuseInode, fh?: FuseFileHandle, options?: FsOptions): Promise<ExactFileStat>;
  open(ino: FuseInode, options?: OpenFileObjectOptions): Promise<FuseFileHandle>;
  read(ino: FuseInode, fh: FuseFileHandle, offset: bigint, size: number, options?: FsOptions): Promise<Uint8Array>;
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
