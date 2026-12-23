import type { FsError } from "./errors.js";
import type { FsOptions } from "./filesystem.js";
import type { PathLimits } from "./virtual-path.js";
import type { ByteSource } from "./io.js";
import type { BytePath, ExactFileStat, ObjectFileType, ObjectMetadata, SpecialFileType } from "./object.js";

/** POSIX advisory byte range: end is exclusive; null covers all future bytes. */
export interface FuseLock {
  readonly type: "read" | "write" | "unlock";
  readonly start: bigint;
  readonly end: bigint | null;
}

export interface FuseGetattrOptions extends FsOptions {
  readonly expected?: FuseRevision;
}

export type FuseIoFlag = "directory" | "nolinks" | "direct" | "cio" | "noatime" | "nocache" | "nonblock";

export interface FuseOpenOptions extends FuseMutationOptions {
  /** Require this payload operation before acquisition. Does not change positioned
   * write semantics; omitted for metadata-only or truncate-only handles. */
  readonly writeOperation?: "write" | "append";
  /** Require synchronization support before acquisition effects; does not perform fsync. */
  readonly synchronization?: "data" | "all";
  readonly access?: "read" | "write" | "readwrite";
  readonly special?: SpecialFileType;
}

export interface FuseAncestorBinding {
  readonly parent: FuseInode;
  readonly name: Uint8Array;
  readonly ino: FuseInode;
}

export interface FuseEntryBinding {
  readonly parent: FuseInode;
  readonly name: Uint8Array;
  readonly expected: FuseRevision | null;
}

export interface FuseMutationOptions extends FsOptions {
  /** Atomic entry/revision guards, including required absence. */
  readonly entries?: readonly FuseEntryBinding[];
  /** Retained namespace bindings checked atomically with the mutation. A moved
   * ancestor rejects EAGAIN, even though its inode remains usable. Unsupported
   * atomic binding guards reject ENOTSUP before effects or producer acquisition. */
  readonly ancestors?: readonly FuseAncestorBinding[];
}

export interface FuseEntryMutationOptions extends FuseMutationOptions {
  readonly expected?: FuseRevision | null;
}

export interface FuseMkdirOptions extends FuseEntryMutationOptions {
  /** Persist an inferred directory without changing an existing marker or mode. */
  readonly materialize?: boolean;
  /** Acquire caller-owned cleanup atomically with creation, or reject ENOTSUP. */
  readonly ownCleanup?: boolean;
  /** Acquire restoration of this final mode with creation, or reject before
   * creating the directory. Restoration survives the creation signal. */
  readonly restoreMode?: number;
}

/** One-shot restoration of a newly created directory's mode. The exact inode
 * remains retained; a replacement pathname never gains this authority. Restore
 * rejects observed foreign mode changes and revalidates admitted confinement.
 * It drains concurrent callers and retires ownership even on failure. Filesystem
 * destruction restores outstanding receipts before releasing their inodes. */
export interface FuseModeRestore {
  restore(): Promise<void>;
}

/** Retire a handle without publishing its private conditional image. Already
 * acknowledged publications and ordinary in-place writes are never rolled back.
 * Wrappers must forward this disposition even during cancelled acquisition. */
export interface FuseReleaseOptions {
  readonly discard?: boolean;
}

export interface FuseDirectoryCreation extends FuseEntry {
  readonly cleanup?: FuseTreeCleanup;
  readonly modeRestore?: FuseModeRestore;
}

export interface FuseCreateOptions extends FuseEntryMutationOptions {
  /** Require this payload operation before creating or truncating the entry. */
  readonly writeOperation?: "write" | "append";
  /** Require synchronization support before acquisition effects; does not perform fsync. */
  readonly synchronization?: "data" | "all";
  /** Acquire revision-bound cleanup. Only mutations through the returned handle
   * advance its revision; foreign mutations invalidate further writes/removal. */
  readonly ownCleanup?: boolean;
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
/** One ordinary removal invocation, including its ancestor traversal. Runtime
 * retires the context after cooperative work settles; providers keep aggregate
 * counters in weak maps keyed by this object, never on shared filesystem state. */
export interface FuseRemovalContext {
  readonly active: boolean;
}
export interface FuseStat extends ExactFileStat {
  /** This directory exists only because descendants exist; mkdir may persist it. */
  readonly implicitDirectory?: boolean;
  readonly revision?: FuseRevision;
  /** Child-directory removal checks a snapshot of emptiness. A concurrent child
   * can survive marker deletion; consumers requiring empty-only removal refuse it. */
  readonly snapshotRmdir?: boolean;
  /** Child removal can enforce revision and namespace ancestor guards. */
  readonly conditionalRemoval?: boolean;
  /** Whether conditional atomic removal is available for this directory tree. */
  readonly treeRemoval?: boolean;
  /** Bounded non-atomic recursive removal is available for this directory. */
  readonly recursiveRemoval?: boolean;
  /** Admission for owning cleanup leases, anonymous files and atomic publication in this directory. */
  readonly treeCleanup?: boolean;
  readonly anonymousFiles?: boolean;
  readonly atomicPublication?: boolean;
  readonly preserveIdentityPublication?: boolean;
  /** Display metadata from the backing resource, not qualified inode authority. */
  readonly identityDomain?: object;
  readonly dev?: bigint;
  readonly ino?: bigint;
  /** Backing inode display version, for equality comparison within identityDomain/dev/ino.
   * Composed directory listings may change independently. Absence means unknown.
   * Never use it as conditional mutation authority. */
  readonly changeVersion?: bigint;
  /** Whether the backing resource enforces the reported permission bits. */
  readonly permissions?: boolean;
  readonly rdevMajor?: bigint;
  readonly rdevMinor?: bigint;
  readonly ioBlockSize?: bigint;
  /** Native convenience I/O uses larger regular-file hints up to 8 MiB,
   * retaining its 64 KiB default for smaller/absent hints. Explicit stream
   * chunk sizes take precedence. This is a transfer hint, not a byte limit. */
  readonly preferredIoBlockSize?: bigint;
  readonly birthtimeNs?: bigint;
  readonly filesystemType?: string;
}

export interface FuseCreatedEntry extends FuseEntry {
  readonly cleanup?: FuseTreeCleanup;
  readonly fh: FuseFileHandle;
  readonly creation: "created" | "opened" | "truncated";
}

export interface FuseAppendResult {
  readonly count: number;
  /** End position of this append, captured by the operation itself. Absence
   * means unknown or unseekable; a later stat cannot reconstruct this receipt. */
  readonly position?: bigint;
}

export interface FuseFileInfo {
  /** Pinned immutable reads and private writes published on flush or release.
   * "conditional" compares the prior generation atomically; "staged" promises
   * no atomic comparison, and keeps truncation private until publication.
   * Both honor release({ discard: true }) for unpublished writes. Reads never
   * switch generations, but may fail if the pinned generation is unavailable.
   * Append selects this handle's private EOF. Omitted is unknown. */
  readonly publication?: "conditional" | "staged";
  /** Arbitrary positioned I/O is supported by this acquired handle. This does
   * not grant read/write access, nor imply a provider-owned shared cursor. */
  readonly seekable: boolean;
  /** Whole-file collection to EOF is supported independently of seekability
   * (for example, a streaming object response). Caller byte limits still apply.
   * Omitted on open-ended sequential descriptors, which require an explicit cap. */
  readonly wholeFile?: boolean;
  /** Append captures its resulting position when observation succeeds. This
   * capability does not guarantee that a failed observation yields a position. */
  readonly appendPosition?: boolean;
}

/** Readiness says whether an attempt need wait, not whether access is granted
 * or the attempt will succeed. EOF is ready; unknown is neither ready nor EOF. */
export type FuseReadiness = "ready" | "blocked" | "unknown";

export interface FusePublicationBackup extends FuseMutationOptions {
  /** Move the replaced entry itself, preserving inode identity, instead of taking a snapshot. */
  readonly rename?: boolean;
  readonly parent: FuseInode;
  readonly name: Uint8Array;
  readonly expected: FuseRevision | null;
}

export interface FusePublishedEntry extends FuseEntry {
  readonly cleanup?: FuseTreeCleanup;
}

export interface FusePublicationOptions extends FuseMutationOptions {
  /** Atomically acquire cleanup for the published file. Removal checks the
   * committed revision, survives invocation cancellation, and retires once. */
  readonly ownCleanup?: boolean;
  /** Atomically save the replaced entry at a guarded backup name. By default
   * the backup is an independent snapshot. With rename it retains the original
   * inode, including links and open handles. */
  readonly backup?: FusePublicationBackup;
  /** Remove these guarded file/symlink companions in the publication commit. */
  readonly remove?: readonly FuseEntryBinding[];
  /** null requires absence. A stale or foreign receipt rejects EAGAIN. */
  readonly expected: FuseRevision | null;
  readonly maxBytes?: number;
  readonly mode?: number;
  readonly atimeNs?: bigint;
  readonly mtimeNs?: bigint;
  /** Update the existing regular inode atomically, including its hardlinks and
   * open handles. Requires an existing expected revision; default replaces it. */
  readonly preserveIdentity?: boolean;
}

/** One regular-file replacement/creation in an atomic publication batch. */
export interface FuseBatchFile extends Pick<FusePublicationOptions, "expected" | "maxBytes" | "mode" | "atimeNs" | "mtimeNs"> {
  readonly parent: FuseInode;
  readonly name: Uint8Array;
  readonly source: ByteSource;
}

export interface FuseRemoveOptions extends FuseMutationOptions {
  /** Compare the entry and its revision atomically with removal. A stale or
   * foreign receipt rejects EAGAIN; unsupported guarded removal rejects ENOTSUP. */
  readonly expected?: FuseRevision;
  /** Return metadata captured after unlink in the same atomic operation, so
   * surviving hardlink receipts cannot accept intervening content changes. */
  readonly returnReceipt?: boolean;
}

export interface FuseRemovalReceipt {
  readonly entry: FuseStat;
  readonly parent: FuseStat;
}

/** Caller-owned cleanup authority for one previously acquired directory. Its
 * lifetime is independent of borrowed filesystem views and creation signals.
 * remove checks the retained parent/name still binds the acquired inode, then
 * removes that whole tree atomically. close retires without removing data. Both
 * are one-shot and drain concurrent callers; failed removal still retires. */
export interface FuseTreeCleanup {
  remove(options?: FsOptions): Promise<void>;
  close(): Promise<void>;
}

export interface FuseDirectoryEntry {
  readonly name: Uint8Array;
  readonly type: ObjectFileType;
  /** Opaque unsigned 64-bit continuation cookie for this directory handle. */
  readonly nextOffset: bigint;
}

/** One relative descendant in a bounded, non-following metadata scan. */
export interface FuseTreeEntry {
  /** Present when stat was requested, except at ordinary-traversal boundaries. */
  readonly attr?: FuseStat;
  readonly path: Uint8Array;
  readonly type: ObjectFileType;
  /** A view boundary that the caller must visit through ordinary traversal. */
  readonly fallback?: boolean;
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
/** Secondary read-only confirmation of an already followed symlink. Both
 * names are byte paths relative to the retained root; the primary walk owns
 * the effective destination. Single-namespace providers need no second walk. */
export interface FuseFollowConfirmation {
  readonly root: FuseInode;
  readonly link: FuseAncestorBinding;
  readonly operand: Uint8Array;
  readonly canonical: Uint8Array;
  readonly confined: boolean;
  readonly followFinal: boolean;
  readonly allowMissing: boolean;
  /** Physical prefix a rooted view removes from absolute symlink contents. */
  readonly absolutePrefix?: Uint8Array;
}

export interface FuseSearchQuery {
  /** Literal content text. Providers may reject unsupported matching with ENOTSUP. */
  readonly text: string;
  readonly caseSensitive: boolean;
  /** Nonnegative safe-integer candidate cap, including zero. */
  readonly limit: number;
}

export interface FuseSearchCandidates {
  /** Unique, normalized, nonempty directory-relative byte paths; no dot components or links. */
  readonly paths: readonly Uint8Array[];
  /** True only for an exhaustive candidate superset for this exact query and scope.
   * Indexed, stale or truncated results must report false. */
  readonly complete: boolean;
}

export interface FuseFileSystem {
  /** Equal non-undefined tokens certify unchanged pathname resolution, search
   * authority and stat metadata across the entire filesystem, including external
   * mutations. Tokens must never be reused after a change. Absence disables
   * metadata reuse; providers may invalidate conservatively. */
  readonly metadataRevision?: object | undefined;
  /** Compare live retained inodes, including aliases through different routes.
   * Undefined means the owning backend cannot establish identity or distinctness. */
  sameInode?(ino: FuseInode, other: FuseInode, options?: FsOptions): Promise<boolean | undefined>;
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
  /** Enforce current parent search authority; a nondirectory parent rejects ENOTDIR.
   * Callers do not need to observe parent metadata before looking up a child. */
  lookup(parent: FuseInode, name: Uint8Array, options?: FsOptions): Promise<FuseEntry>;
  /** Ownership transfers on admitted cleanup. Rejection need not mean no effect;
   * callers must not restore counts or blindly replay cleanup after an error.
   * The backend owns settlement, including ambiguous remote acknowledgements. */
  forget(ino: FuseInode, count: number): Promise<void>;
  /** POSIX F_OK=0, R_OK=4, W_OK=2, X_OK=1, checked against current authority.
   * Synchronization admission also applies to prospective children of a directory,
   * so copying providers can reject unsupported destinations before publication. */
  /** For write access, appendBytes admits additional bytes on a regular file,
   * or the full size of a prospective child on a directory, against configured
   * quotas before copy-up. copyUp describes the missing path components (leaf
   * last) and surviving source bytes/chunk count, so providers can also admit namespace and
   * temporary publication/resize storage. The subsequent write still checks live capacity. */
  access(ino: FuseInode, mask: number, options?: FsOptions & Pick<FuseOpenOptions, "synchronization" | "writeOperation"> & { readonly appendBytes?: bigint; readonly copyUp?: { readonly names: readonly Uint8Array[]; readonly size: bigint; readonly chunks: number } }): Promise<void>;
  /** Observe the selected retained inode or handle image. An expected receipt is
   * compared by its owning backend in this observation: stale receipts reject
   * EAGAIN and unavailable exact comparison rejects ENOTSUP. This is read-only;
   * it does not require a namespace binding or change live, private or snapshot
   * handle semantics. It grants no atomicity across a separate read or mutation. */
  getattr(ino: FuseInode, fh?: FuseFileHandle, options?: FuseGetattrOptions): Promise<FuseStat>;
  /** Read-only metadata; undefined means the named attribute does not exist. */
  getxattr?(ino: FuseInode, name: string, options?: FsOptions): Promise<Uint8Array | undefined>;
  listxattr?(ino: FuseInode, options?: FsOptions): Promise<readonly string[]>;
  /** Named virtual control operation on a retained open file. The backend selects
   * the operation and authority by inode/handle, never by caller-supplied paths.
   * A read-only mount does not prohibit external effects (for example MCP tools).
   * This is a virtual ABI, not a host kernel ioctl or a filesystem write fallback. */
  ioctl?(ino: FuseInode, fh: FuseFileHandle, operation: string, input: Uint8Array, options?: FsOptions): Promise<Uint8Array>;
  /** Apply I/O controls to this retained handle before reading or mutating it.
   * Directory/link guards inspect the held inode, never re-resolve a pathname.
   * Flags accumulate. Unsupported guarantees reject ENOTSUP; cache eviction is
   * advisory and does not promise persistence. Volatile stores have no page cache. */
  setIoFlags?(ino: FuseInode, fh: FuseFileHandle, flags: ReadonlySet<FuseIoFlag>, options?: FsOptions): Promise<void>;
  /** Observe a retained directory's current absolute spelling in this view.
   * Rename may immediately stale it; it conveys no authority. Unlinked or
   * outside-view directories reject ENOENT; other inode types reject ENOTDIR. */
  getpath?(ino: FuseInode, options?: FsOptions): Promise<BytePath>;
  /** These three operations form one optional capability. Owners are opaque
   * process/session identities shared by all of their descriptors. Providers
   * arbitrate atomically across all views of the same backing inode, including
   * aliases. A conflicting setlk rejects EAGAIN without changing existing locks.
   * getlk excludes the caller's locks and returns undefined when unblocked.
   * Blocking locks and shared-memory/WAL synchronization are not implied. */
  getlk?(ino: FuseInode, fh: FuseFileHandle, owner: object, lock: FuseLock, options?: FsOptions): Promise<FuseLock | undefined>;
  setlk?(ino: FuseInode, fh: FuseFileHandle, owner: object, lock: FuseLock, options?: FsOptions): Promise<void>;
  /** Release every lock this owner holds on the retained inode, even when closing
   * a different descriptor. Cleanup must work after cancellation and be harmless
   * when no locks exist. release/destroy also retire locks acquired via a handle. */
  releaseLocks?(ino: FuseInode, fh: FuseFileHandle, owner: object): Promise<void>;
  open(ino: FuseInode, options?: FuseOpenOptions): Promise<FuseFileHandle>;
  /** Read one complete regular-file image from a retained inode without acquiring
   * a handle. maxBytes is a nonnegative safe integer or Infinity, enforced before
   * fetching content; overflow rejects EFBIG, never truncates. Providers retain
   * their own allocation bounds even when maxBytes is Infinity. Read authority and
   * inode ownership are checked for this operation. Unsupported inodes or bounds
   * reject ENOTSUP before reading. Ordinary handles and streams remain live. */
  readAll?(ino: FuseInode, maxBytes: number, options?: FsOptions): Promise<Uint8Array>;
  /** Observe child metadata without retaining its inode. Require parent search,
   * not child read permission. Symlinks return their own metadata. */
  statChild?(parent: FuseInode, name: Uint8Array, options?: FsOptions): Promise<FuseStat>;
  /** statChild for 1 to 1000 names, duplicates allowed, in one operation. Results align with names;
   * a name's failure is its FsError, and ENOTSUP for a name or the whole call
   * means the caller observes it another way. */
  statChildren?(parent: FuseInode, names: readonly Uint8Array[], options?: FsOptions): Promise<readonly (FuseStat | FsError)[]>;
  /** Return one complete directory of at most 128 entries without a handle.
   * Undefined name lists the retained parent itself, requiring read but no extra
   * search permission. Named children require parent search and directory read;
   * symlinks reject ENOTSUP before enumeration. maxEntries is the caller's
   * nonnegative safe integer or Infinity cap: overflow rejects EFBIG. The
   * independent 128-entry optimization bound rejects ENOTSUP before entries. */
  readdirChild?(parent: FuseInode, name: Uint8Array | undefined, maxEntries: number, options?: FsOptions): Promise<readonly FuseDirectoryEntry[]>;
  /** Complete descendants, without following links or acquiring references.
   * maxDepth is relative to ino; zero returns no descendants. Excluded immediate
   * child names and their subtrees are omitted. Enforce the same metadata/search
   * authority as ordinary traversal. stat requests complete attributes except at
   * fallback boundaries. Unsupported cases or capacity overflow
   * reject ENOTSUP before returning any entries; never silently truncate.
   */
  scanTree?(ino: FuseInode, maxEntries: number, maxDepth: number,
    options?: FsOptions & { readonly exclude?: readonly Uint8Array[]; readonly stat?: boolean }): Promise<readonly FuseTreeEntry[]>;
  /** Provider-native regular-file candidates below a retained directory, without
   * following links, acquiring references or returning content. Enforce ordinary
   * traversal and read authorization before disclosing candidates. Bound provider
   * work/results and honor cancellation; unsupported scopes reject ENOTSUP without
   * walking. Candidates convey no read authority: callers resolve and read through
   * the current filesystem, then verify matches. Never use incomplete results to
   * replace exhaustive traversal unless the caller explicitly requests indexed search. */
  searchCandidates?(ino: FuseInode, query: FuseSearchQuery, options?: FsOptions): Promise<FuseSearchCandidates>;
  /** Read one complete regular-file child of a retained directory without
   * acquiring a leaf inode or handle. Enforce parent search and child read
   * authority and the readAll byte bounds before fetching content. Never follow symlinks;
   * unsupported children reject ENOTSUP before reading. Concurrent namespace or
   * content changes may reject ENOENT/EAGAIN, never switch or stale-return bytes. */
  readChild?(parent: FuseInode, name: Uint8Array, maxBytes: number, options?: FsOptions): Promise<Uint8Array>;
  /** Save one buffer of at most 4 MiB to an ordinary child without a leaf handle.
   * Atomically create a regular file or replace its contents in place, retaining
   * an existing inode and mode; mode applies only to creation. Check parent/child
   * write authority and never follow symlinks. Unsupported targets or controls
   * reject ENOTSUP before effects. A dispatched failure must never be replayed. */
  writeChild?(parent: FuseInode, name: Uint8Array, bytes: Uint8Array, options?: FsOptions & { readonly mode?: number }): Promise<void>;
  /** Acquire a read-only half-open byte range on a regular file. Reads use absolute
   * offsets and stop at endExclusive (or EOF); getattr retains full-file metadata.
   * Uses the existing read/getattr/release operations and preserves provider
   * validation and byte admission. Unsupported providers or inodes reject ENOTSUP
   * before acquisition; callers may fall back to ordinary read semantics. */
  openReadRange?(ino: FuseInode, start: bigint, endExclusive: bigint | undefined, options?: FsOptions): Promise<FuseFileHandle>;
  /** Acquire a read-only regular-file snapshot. Contents, size and content revision
   * stay fixed until release; ordinary open handles retain their live semantics.
   * Uses the existing read/getattr/seekEnd/release operations. Unsupported inodes
   * reject ENOTSUP before acquisition; implementations must never return a live
   * handle instead. Allocation and retained-handle quotas still apply. */
  openSnapshot?(ino: FuseInode, options?: FsOptions): Promise<FuseFileHandle>;
  /** Observe the retained handle, never its former pathname. Missing support
   * (absent method or ENOTSUP) is unknown; file type cannot establish seekability. */
  fileInfo?(ino: FuseInode, fh: FuseFileHandle, options?: FsOptions): Promise<FuseFileInfo>;
  /** Ask the acquired resource for its SEEK_END position. Do not reconstruct
   * this from metadata for special files. Missing support rejects ENOTSUP. */
  seekEnd?(ino: FuseInode, fh: FuseFileHandle, options?: FsOptions): Promise<bigint>;
  /** Observe without consuming bytes, starting producer work or advancing a
   * cursor. Valid for write-only handles too.
   * Missing support is an absent method or ENOTSUP, distinct from an explicit
   * unknown result. Cancellation affects only this observation.
   * Release drains admitted probes. */
  probeRead?(ino: FuseInode, fh: FuseFileHandle, options?: FsOptions): Promise<FuseReadiness>;
  read(ino: FuseInode, fh: FuseFileHandle, offset: bigint, size: number, options?: FsOptions): Promise<Uint8Array>;
  /** Optional mutations operate on retained authority only. Absence means
   * ENOTSUP, never permission to fall back to the inode's former pathname.
   * Open access is captured by the handle; offsets are signed off_t values.
   * Writes report actual settled progress, including after cancellation.
   * Supplied namespace guards apply to this operation, not only acquisition. */
  write?(ino: FuseInode, fh: FuseFileHandle, offset: bigint, bytes: Uint8Array, options?: FuseMutationOptions): Promise<number>;
  /** Select EOF and append in one backend operation, without stat/write emulation.
   * Preserve settled progress even if cancellation or position observation fails. */
  append?(ino: FuseInode, fh: FuseFileHandle, bytes: Uint8Array, options?: FuseMutationOptions): Promise<FuseAppendResult>;
  /** Validate all fields before applying changes. A supplied handle must belong
   * to ino; resizing requires its captured write access. Without a handle,
   * validate current inode authority. Unsupported fields reject ENOTSUP. */
  setattr?(ino: FuseInode, changes: FuseAttributes, fh?: FuseFileHandle, options?: FuseMutationOptions & { readonly expected?: FuseRevision }): Promise<FuseStat>;
  /** Flush settles buffered publication; fsync additionally requests storage
   * synchronization (dataOnly omits optional metadata synchronization). */
  flush?(ino: FuseInode, fh: FuseFileHandle, options?: FsOptions): Promise<void>;
  fsync?(ino: FuseInode, fh: FuseFileHandle, dataOnly: boolean, options?: FsOptions): Promise<void>;
  /** Successful entry-returning mutations acquire one lookup reference. Create
   * also acquires an independent open handle. Final symlinks are never followed. */
  create?(parent: FuseInode, name: Uint8Array, options: FuseCreateOptions): Promise<FuseCreatedEntry>;
  /** Create a private regular file in the retained directory's storage domain.
   * Acquires one lookup reference and a readwrite handle, with nlink zero and no
   * namespace entry until explicitly linked. Absent support rejects ENOTSUP;
   * never emulate with named creation followed by unlink. Final release/forget
   * reclaims an unpublished file. Linking a previously removed file is refused. */
  createAnonymous?(parent: FuseInode, mode: number, options?: FsOptions): Promise<FuseCreatedEntry>;
  /** Undefined selects the provider's default directory mode through any scoped
   * creation mask. An explicit mode retains the caller's requested permissions. */
  mkdir?(parent: FuseInode, name: Uint8Array, mode: number | undefined, options?: FuseMkdirOptions): Promise<FuseDirectoryCreation>;
  unlink?(parent: FuseInode, name: Uint8Array, options?: FuseRemoveOptions): Promise<FuseRemovalReceipt | void>;
  rmdir?(parent: FuseInode, name: Uint8Array, options?: FuseRemoveOptions): Promise<FuseRemovalReceipt | void>;
  /** Ordinary non-atomic snapshot removal. Reserve configured aggregate limits
   * before deleting any member. Conditional revisions/receipts must be refused;
   * callers needing atomic tree detachment use removeTree instead. */
  removeRecursive?(parent: FuseInode, name: Uint8Array, options?: FuseRemoveOptions): Promise<void>;
  /** Atomically detach a directory tree after comparing its current entry
   * receipt. Refusal leaves the entire tree unchanged; never moves to trash. */
  removeTree?(parent: FuseInode, name: Uint8Array, options: FuseMutationOptions & { readonly expected: FuseRevision }): Promise<void>;
  prepareTreeCleanup?(parent: FuseInode, name: Uint8Array, ino: FuseInode, options?: FuseMutationOptions): Promise<FuseTreeCleanup>;
  /** Verify an active caller-owned cleanup capability belongs to this inode.
   * Views translate inode qualification; foreign or retired leases reject EAGAIN. */
  checkEntries?(options: FuseMutationOptions): Promise<void>;
  checkTreeCleanup?(cleanup: FuseTreeCleanup, ino: FuseInode, options?: FsOptions): Promise<void>;
  /** Explicit recoverable whole-entry removal. Ordinary unlink/rmdir/removeTree
   * never call trash. The provider retains restore authority independently. */
  trashPut?(parent: FuseInode, name: Uint8Array, options?: FsOptions): Promise<void>;
  /** A retained directory selects the provider; displayed paths grant no authority. */
  trashList?(directory: FuseInode, options?: FsOptions): Promise<readonly { readonly item: string; readonly path: string; readonly deletionDate: string }[]>;
  trashRestore?(directory: FuseInode, item: string, options?: FsOptions): Promise<void>;
  rename?(parent: FuseInode, name: Uint8Array, destination: FuseInode, newName: Uint8Array, options?: FuseMutationOptions & { readonly noReplace?: boolean }): Promise<void>;
  /** Admit the route for a prospective hard link without creating either name.
   * Both parents are retained directories. The later link still checks its binding guards. */
  checkLink?(sourceParent: FuseInode, sourceName: Uint8Array, targetParent: FuseInode, targetName: Uint8Array, options?: FsOptions): Promise<void>;
  link?(ino: FuseInode, parent: FuseInode, name: Uint8Array, options?: FuseEntryMutationOptions & Pick<FusePublicationOptions, "backup">): Promise<FuseEntry>;
  symlink?(parent: FuseInode, name: Uint8Array, target: Uint8Array, options?: FuseMutationOptions): Promise<FuseEntry>;
  /** Consume source privately with backpressure, then compare the current entry
   * revision and publish atomically in the retained parent. Conflicts and source
   * failures leave the namespace unchanged. Never emulate with lookup/write.
   * Iteration is acquired only after admission; unstarted producer resources
   * remain caller-owned when validation or policy refuses the operation.
   * Existing handles keep their original inode and bytes after replacement.
   * Return the committed receipt even if cancellation arrives after commit. */
  publish?(parent: FuseInode, name: Uint8Array, source: ByteSource, options: FusePublicationOptions): Promise<FusePublishedEntry>;
  /** Stage every source privately, then install all regular files in one owning
   * storage transaction after revalidating targets and shared mutation guards.
   * Duplicate/invalid targets and unsupported routes reject before acquiring any
   * producer. Failure or cancellation leaves every destination unchanged. Parents
   * may differ within one storage session; cross-provider emulation is forbidden.
   * Results follow input order and each owns one lookup reference. No backup,
   * cleanup, identity preservation or companion removal is performed. */
  publishBatch?(files: readonly FuseBatchFile[], options?: FuseMutationOptions): Promise<FuseEntry[]>;
  /** Atomically publish a symlink without following the current entry. */
  publishSymlink?(parent: FuseInode, name: Uint8Array, target: Uint8Array, options: Omit<FusePublicationOptions, "preserveIdentity">): Promise<FuseEntry>;
  /** Revoke this handle immediately. A view may defer backing cleanup while
   * admitted operations still borrow the handle, including reentrant close from
   * that operation. Completion transfers cleanup ownership; it does not prove
   * backing storage has been reclaimed. destroy drains deferred cleanup and
   * reports its failures. Idle cleanup failures are returned here. */
  release(ino: FuseInode, fh: FuseFileHandle, options?: FuseReleaseOptions): Promise<void>;
  confirmFollow?(proof: FuseFollowConfirmation, options?: FsOptions): Promise<void>;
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
  /** Synchronize the retained directory. Volatile memory has no pending disk writes. */
  fsyncdir?(ino: FuseInode, dh: FuseDirectoryHandle, dataOnly: boolean, options?: FsOptions): Promise<void>;
  /** Revoke the directory handle and retire its pin after admitted directory operations.
   * Same deferred cleanup ownership and failure semantics as release. */
  releasedir(ino: FuseInode, dh: FuseDirectoryHandle): Promise<void>;
}

export interface ResolvedFusePath extends FuseEntry {
  /** Bindings of the final resolved walk, retained until forget(). */
  readonly ancestors: readonly FuseAncestorBinding[];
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
  readonly maxSymlinks?: number;
  /** Borrowed retained directory defining the traversal boundary. */
  readonly root?: FuseInode;
}

export type FusePath = string | BytePath;
