import { MemoryFileLocks } from "./locks.js";
import { registerFuseIdentity } from "../fuse-identity.js";

import type { FuseLock, FuseBatchFile, FusePublicationBackup, FuseEntry, FuseRevision, FuseStat, FuseDirectoryEntry, FuseDirectoryHandle, FuseFileHandle, FuseFileSystem, FuseInode, FuseMutationOptions, FuseTreeCleanup, FuseModeRestore } from "../../contracts/fuse.js";

import { type FuseCensusDirectories, fuseAtomicInspections, fuseCommitGuard, fuseCopyUpCensus, fuseQuotaCensus, registerFuseCensus } from "../fuse-atomic.js";

import { BytePath, fileOffset } from "../../contracts/object.js";

import { FsError } from "../../contracts/errors.js";
import { composeAbortSignals, type AbortSignalScope } from "../../contracts/abort.js";

import type { ErrnoCode } from "../../contracts/errors.js";

import type { FsOptions } from "../../contracts/filesystem.js";

import { readBytes } from "../../contracts/io.js";

import { validatePath } from "../../contracts/virtual-path.js";

import { MemoryAllocation, MemoryLedger } from "./ledger.js";

import { normalizeMemoryFileSystemLimits, type MemoryFileSystemOptions } from "./limits.js";

interface Metadata {
  revision: number;
  mode: number;
  ino: number;
  nlink: number;
  atimeNs: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
  birthtimeNs: bigint;
  references: number;
}

interface FileNode extends Metadata {
  type: "file";
  sourceRef?: Uint8Array | undefined;
  byteLength: number;
  view: Uint8Array | undefined;
  data: Uint8Array;
  allocation: MemoryAllocation;
}

class MemoryFileNode implements FileNode {
  declare readonly type: "file";
  declare revision: number;
  declare mode: number;
  declare ino: number;
  declare nlink: number;
  declare atimeNs: bigint;
  declare mtimeNs: bigint;
  declare ctimeNs: bigint;
  declare birthtimeNs: bigint;
  declare references: number;
  declare byteLength: number;
  declare view: Uint8Array | undefined;
  declare allocation: MemoryAllocation;
  // A fresh view of owned content identifies this write, never a caller buffer.
  declare sourceRef?: Uint8Array | undefined;

  constructor(mode: number, ino: number, now: bigint, byteLength: number, allocation: MemoryAllocation, view?: Uint8Array, sourceRef?: Uint8Array) {
    this.revision = 0;
    this.mode = mode;
    this.ino = ino;
    this.nlink = 1;
    this.atimeNs = now;
    this.mtimeNs = now;
    this.ctimeNs = now;
    this.birthtimeNs = now;
    this.references = 0;
    this.byteLength = byteLength;
    this.allocation = allocation;
    this.view = view;
    this.sourceRef = sourceRef;
  }

  get data(): Uint8Array {
    return this.view ??= (this.byteLength === this.allocation.data.byteLength ? this.allocation.data : this.allocation.data.subarray(0, this.byteLength));
  }

  set data(value: Uint8Array) {
    this.view = value;
    this.byteLength = value.byteLength;
  }
}

Object.assign(MemoryFileNode.prototype, {
  type: "file",
  revision: 0,
  nlink: 1,
  references: 0,
  sourceRef: undefined,
});

const EMPTY_ALLOC_BYTES = new Uint8Array(0);

const DUMMY_POOL_LEDGER = new MemoryLedger(normalizeMemoryFileSystemLimits({}));

const DUMMY_POOL_ALLOCATION = new MemoryAllocation(EMPTY_ALLOC_BYTES, DUMMY_POOL_LEDGER);

const DUMMY_POOL_FILE_NODE = new MemoryFileNode(0, 0, 0n, 0, DUMMY_POOL_ALLOCATION, DUMMY_POOL_ALLOCATION.data);

DUMMY_POOL_FILE_NODE.atimeNs = DUMMY_POOL_FILE_NODE.mtimeNs = DUMMY_POOL_FILE_NODE.ctimeNs = DUMMY_POOL_FILE_NODE.birthtimeNs = 1700000000000000000n;

const EMPTY_DIR_KEYS: string[] = [];

const EMPTY_DIR_VALS: MemoryNode[] = [];

const MAX_EMPTY_DIRECTORY_CAPACITY = 64;

class FastDirectoryEntriesMap implements Map<string, MemoryNode> {
  cache: MemoryCache | undefined;
  _generation = 0;
  // Use the runtime's string index; ordered slots remain the directory cookies.
  private readonly _index = new Map<string, number>();
  _keys: string[] = EMPTY_DIR_KEYS;
  _vals: MemoryNode[] = EMPTY_DIR_VALS;
  _next = 0;
  size = 0;
  directoryCount = 0;
  readonly [Symbol.toStringTag] = "Map";

  get(k: string): MemoryNode | undefined {
    const idx = this._index.get(k);
    return idx === undefined ? undefined : this._vals[idx];
  }

  has(k: string): boolean {
    return this._index.has(k);
  }

  private _rebuild(newCap: number): void {
    const oldKeys = this._keys;
    const oldVals = this._vals;
    const oldNext = this._next;
    const newKeys = newCap === oldKeys.length ? oldKeys : new Array<string>(newCap).fill("");
    const newVals = newCap === oldVals.length ? oldVals : new Array<MemoryNode>(newCap).fill(DUMMY_POOL_FILE_NODE);
    let writeIdx = 0;
    for (let i = 0; i < oldNext; i++) {
      const v = oldVals[i]!;
      if (v === DUMMY_POOL_FILE_NODE) continue;
      const k = oldKeys[i]!;
      newKeys[writeIdx] = k;
      newVals[writeIdx] = v;
      this._index.set(k, writeIdx++);
    }
    if (newKeys === oldKeys) {
      for (let i = writeIdx; i < oldNext; i++) {
        newKeys[i] = "";
        newVals[i] = DUMMY_POOL_FILE_NODE;
      }
    }
    this._keys = newKeys;
    this._vals = newVals;
    this._next = writeIdx;
    this._generation++;
  }

  set(k: string, v: MemoryNode): this {
    const idx = this._index.get(k);
    // New leaf names can update the census locally, including external writes
    // and hardlinks. Replacements and tree changes still rebuild it.
    if (this.cache && (idx !== undefined || v.type === "directory")) this.cache.census = undefined;
    const census = this.cache?.census;
    const copies = census?.directoryEntries.get(this) ?? 0;
    const oldPages = copies ? Math.max(1, Math.ceil(this.size / 256))
      + (this.size > 0 && this.size % 256 === 0 && this._vals[this._next - 1] === DUMMY_POOL_FILE_NODE ? 1 : 0) : 0;
    if (idx !== undefined) {
      if (this._vals[idx] !== v) {
        if (this._vals[idx]!.type === "directory") this.directoryCount--;
        if (v.type === "directory") this.directoryCount++;
        this._vals[idx] = v;
        this._generation++;
      }
      return this;
    }
    if (this._next >= this._keys.length) {
      this._rebuild(this._keys.length === 0 ? 8 : (this.size * 2 <= this._keys.length ? this._keys.length : this._keys.length * 2));
    }
    const entryIdx = this._next++;
    this._index.set(k, entryIdx);
    this._keys[entryIdx] = k;
    this._vals[entryIdx] = v;
    this.size++;
    if (v.type === "directory") this.directoryCount++;
    this._generation++;
    if (census && copies && v.type !== "directory") {
      const count = census.counts.get(v) ?? 0n;
      census.counts.set(v, count + BigInt(copies));
      census.total += BigInt(v.type === "file" ? v.byteLength : new TextEncoder().encode(v.target).length) * BigInt(copies);
      if (!count) census.files++;
      census.aliases += copies - (count ? 0 : 1);
      census.names += copies;
      const pages = (Math.max(1, Math.ceil(this.size / 256)) - oldPages) * copies;
      census.pages += pages;
      census.overlayPages += (Math.floor(this.size / 256) - Math.floor((this.size - 1) / 256)) * copies;
      census.operations += copies + pages;
      if (!Number.isSafeInteger(this._generation)) this.cache!.census = undefined;
    }
    return this;
  }

  delete(k: string): boolean {
    const idx = this._index.get(k);
    if (idx === undefined) return false;
    const node = this._vals[idx]!;
    // Removing a leaf changes only its name charges and this directory's pages.
    // Retained unlinked nodes remain accounted by quota on each admission.
    if (this.cache && node.type === "directory") this.cache.census = undefined;
    const census = this.cache?.census;
    const copies = census?.directoryEntries.get(this) ?? 0;
    const oldPages = copies ? Math.max(1, Math.ceil(this.size / 256))
      + (this.size % 256 === 0 && this._vals[this._next - 1] === DUMMY_POOL_FILE_NODE ? 1 : 0) : 0;
    if (node.type === "directory") this.directoryCount--;
    this._index.delete(k);
    this._keys[idx] = "";
    this._vals[idx] = DUMMY_POOL_FILE_NODE;
    this.size--;
    this._generation++;
    // Bound enumeration by live entries; each rebuild is paid for by deletions.
    if (this.size === 0) {
      this._next = 0;
      // Keep small-directory churn cheap without retaining peak listing buffers.
      if (this._keys.length > MAX_EMPTY_DIRECTORY_CAPACITY) {
        this._keys = EMPTY_DIR_KEYS;
        this._vals = EMPTY_DIR_VALS;
      }
    } else if (this.size * 2 <= this._next) this._rebuild(this._keys.length);
    if (census && copies && node.type !== "directory") {
      const count = census.counts.get(node)! - BigInt(copies);
      if (count) census.counts.set(node, count);
      else { census.counts.delete(node); census.files--; }
      census.total -= BigInt(node.type === "file" ? node.byteLength : new TextEncoder().encode(node.target).length) * BigInt(copies);
      census.aliases -= copies - (count ? 0 : 1);
      census.names -= copies;
      const pages = (Math.max(1, Math.ceil(this.size / 256))
        + (this.size > 0 && this.size % 256 === 0 && this._vals[this._next - 1] === DUMMY_POOL_FILE_NODE ? 1 : 0) - oldPages) * copies;
      census.pages += pages;
      census.overlayPages += (Math.floor(this.size / 256) - Math.floor((this.size + 1) / 256)) * copies;
      census.operations += pages - copies;
      if (!Number.isSafeInteger(this._generation)) this.cache!.census = undefined;
    }
    return true;
  }

  clear(): void {
    if (this.cache) this.cache.census = undefined;
    if (this._next > 0) {
      this._index.clear();
      if (this._keys.length > MAX_EMPTY_DIRECTORY_CAPACITY) {
        this._keys = EMPTY_DIR_KEYS;
        this._vals = EMPTY_DIR_VALS;
      } else {
        for (let i = 0; i < this._next; i++) {
          this._keys[i] = "";
          this._vals[i] = DUMMY_POOL_FILE_NODE;
        }
      }
      this._next = 0;
      this.size = 0;
      this.directoryCount = 0;
      this._generation++;
    }
  }

  forEach(callbackfn: (value: MemoryNode, key: string, map: Map<string, MemoryNode>) => void, thisArg?: unknown): void {
    const next = this._next;
    const keys = this._keys;
    const vals = this._vals;
    for (let i = 0; i < next; i++) {
      const v = vals[i]!;
      if (v !== DUMMY_POOL_FILE_NODE) {
        if (thisArg !== undefined) callbackfn.call(thisArg, v, keys[i]!, this);
        else callbackfn(v, keys[i]!, this);
      }
    }
  }

  *keys(): MapIterator<string> {
    for (let i = 0; i < this._next; i++) {
      if (this._vals[i] !== DUMMY_POOL_FILE_NODE) yield this._keys[i]!;
    }
  }

  *values(): MapIterator<MemoryNode> {
    for (let i = 0; i < this._next; i++) {
      const v = this._vals[i]!;
      if (v !== DUMMY_POOL_FILE_NODE) yield v;
    }
  }

  *entries(): MapIterator<[string, MemoryNode]> {
    for (let i = 0; i < this._next; i++) {
      const v = this._vals[i]!;
      if (v !== DUMMY_POOL_FILE_NODE) yield [this._keys[i]!, v];
    }
  }

  [Symbol.iterator](): MapIterator<[string, MemoryNode]> {
    return this.entries();
  }
}

const SHARED_POOL_CAPACITY = 256;

const SHARED_DIR_POOL_CAPACITY = 64;

const sharedFileNodePool: MemoryFileNode[] = new Array<MemoryFileNode>(SHARED_POOL_CAPACITY).fill(DUMMY_POOL_FILE_NODE);

let sharedFileNodePoolLen = 0;

const sharedDirectoryNodePool: MemoryDirectoryNode[] = new Array<MemoryDirectoryNode>(SHARED_DIR_POOL_CAPACITY);

let sharedDirectoryNodePoolLen = 0;

const sharedRemovedScratch: MemoryNode[] = new Array<MemoryNode>(SHARED_POOL_CAPACITY).fill(DUMMY_POOL_FILE_NODE);

let sharedRemovedLen = 0;

let sharedRemovedKeyChars = 0;

let sharedRemovedKeyEntries = 0;

function collectRemovedChild(child: MemoryNode, name: string): void {
  if (sharedRemovedLen < sharedRemovedScratch.length) {
    sharedRemovedScratch[sharedRemovedLen++] = child;
  } else {
    sharedRemovedScratch.push(child);
    sharedRemovedLen++;
  }
  sharedRemovedKeyChars += name.length;
  sharedRemovedKeyEntries++;
}

function replenishSharedMemoryPools(): void {
  while (sharedFileNodePoolLen < 112) {
    sharedFileNodePool[sharedFileNodePoolLen++] = new MemoryFileNode(0, 0, 0n, 0, DUMMY_POOL_ALLOCATION, undefined);
  }
  while (sharedDirectoryNodePoolLen < 16) {
    sharedDirectoryNodePool[sharedDirectoryNodePoolLen++] = new MemoryDirectoryNode(0, 0, 0n);
  }
}

interface DirectoryNode extends Metadata {
  type: "directory";
  entries: FastDirectoryEntriesMap;
}

class MemoryDirectoryNode implements DirectoryNode {
  declare readonly type: "directory";
  declare mode: number;
  declare ino: number;
  declare nlink: number;
  declare references: number;
  declare revision: number;
  declare atimeNs: bigint;
  declare mtimeNs: bigint;
  declare ctimeNs: bigint;
  declare birthtimeNs: bigint;
  declare entries: FastDirectoryEntriesMap;

  constructor(mode: number, ino: number, now: bigint) {
    this.revision = 0;
    this.mode = mode;
    this.ino = ino;
    this.nlink = 1;
    this.references = 0;
    this.atimeNs = now;
    this.mtimeNs = now;
    this.ctimeNs = now;
    this.birthtimeNs = now;
    this.entries = new FastDirectoryEntriesMap();
  }
}

Object.assign(MemoryDirectoryNode.prototype, {
  type: "directory",
  revision: 0,
  nlink: 1,
  references: 0,
});

const DUMMY_POOL_DIR_NODE = new MemoryDirectoryNode(0, 0, 0n);

DUMMY_POOL_DIR_NODE.atimeNs = DUMMY_POOL_DIR_NODE.mtimeNs = DUMMY_POOL_DIR_NODE.ctimeNs = DUMMY_POOL_DIR_NODE.birthtimeNs = 1700000000000000000n;

interface SymlinkNode extends Metadata {
  type: "symlink";
  target: string;
}

type MemoryNode = FileNode | DirectoryNode | SymlinkNode;

interface Location {
  node: MemoryNode | undefined;
  parent: DirectoryNode;
  name: string;
  path: string;
}

class MemoryCache {
  // Only namespace accounting is cached. Retained handles and snapshots are
  // accounted by the quota wrapper on every admission.
  census: {
    total: bigint;
    counts: Map<MemoryNode, bigint>;
    files: number;
    aliases: number;
    directories: number;
    directoryNames: FuseCensusDirectories;
    directoryEntries: Map<FastDirectoryEntriesMap, number>;
    names: number;
    operations: number;
    pages: number;
    overlayPages: number;
    depth: number;
  } | undefined;
  readonly files: FileNode[] = [];
  readonly directories: DirectoryNode[] = [];
  readonly removedScratch: MemoryNode[] = [];
  lastFastDirPrefix = "";
  lastFastDirNode: DirectoryNode | undefined = undefined;
  lastFastFilePath = "";
  lastFastFileName = "";
  lastFastFileNode: FileNode | undefined = undefined;

  clearWrites(): void {
    this.lastFastDirPrefix = "";
    this.lastFastDirNode = undefined;
    this.lastFastFilePath = "";
    this.lastFastFileName = "";
    this.lastFastFileNode = undefined;
  }
}

const typeModes = { file: 0o100000, directory: 0o040000, symlink: 0o120000 } as const;

const preferredIoBlockSize = 64 * 1024;

function validateLock(lock: FuseLock): void {
  if (!lock || !["read", "write", "unlock"].includes(lock.type) || typeof lock.start !== "bigint" || lock.start < 0n
    || lock.end !== null && (typeof lock.end !== "bigint" || lock.end <= lock.start)) throw new FsError("EINVAL", { syscall: "lock" });
}

const ext4HtreeEof64 = (1n << 63n) - 1n;

const memoryCaches = new WeakMap<MemoryLedger, MemoryCache>();

export class MemoryStore {createFuseFileSystem(): FuseFileSystem {
    this.views++;
    type Inode = { node: MemoryNode; lookups: number; handles: number; operations: number };
    const root = Object.freeze({}) as FuseInode;
    const inodes = new Map<FuseInode, Inode>([[root, { node: this.root, lookups: 0, handles: 0, operations: 0 }]]);
    const identities = new WeakMap<MemoryNode, FuseInode>([[this.root, root]]);
    const anonymous = new WeakSet<MemoryNode>();
    type OutputOwnership = { target: Location; revision: number };
    const handles = new Map<FuseFileHandle, { ino: FuseInode; inode: Inode; access: "read" | "write" | "readwrite"; noAtime?: boolean; ownership?: OutputOwnership; snapshot?: { allocation: MemoryAllocation; data: Uint8Array; attr: FuseStat } }>();
    const lockOwners = new Map<FuseFileHandle, Set<object>>();
    const directories = new Map<FuseDirectoryHandle, { ino: FuseInode; inode: Inode; generation: number }>();
    const pending = new Set<Promise<void>>();
    const treeCleanups = new Map<FuseTreeCleanup, MemoryNode>();
    const modeRestores = new Set<FuseModeRestore>();
    const publicationAbort = new AbortController();
    let suppressedCleanup: { reason: unknown } | undefined;
    const revisions = new WeakMap<FuseRevision, { node: MemoryNode; ino: number; revision: number }>();
    const revisionCache = new WeakMap<MemoryNode, FuseRevision>();
    let closed = false;
    let destruction: Promise<void> | undefined;
    const encoder = new TextEncoder();
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    const fail = (code: ErrnoCode, syscall: string): never => { throw new FsError(code, { syscall }); };
    const inode = (ino: FuseInode, syscall: string): Inode => {
      if (closed) return fail("EBADF", syscall);
      return inodes.get(ino) ?? fail("EBADF", syscall);
    };
    const handle = (ino: FuseInode, fh: FuseFileHandle, syscall: string): Inode => {
      if (closed) return fail("EBADF", syscall);
      const opened = handles.get(fh);
      if (!opened || opened.ino !== ino) return fail("EBADF", syscall);
      return opened.inode;
    };
    const publicationTime = (value: bigint | undefined): bigint | undefined => {
      if (value !== undefined && typeof value !== "bigint") return fail("EINVAL", "publish");
      return value;
    };
    const revision = (node: MemoryNode): FuseRevision => {
      const previous = revisionCache.get(node), captured = previous && revisions.get(previous);
      if (captured?.ino === node.ino && captured.revision === node.revision) return previous!;
      const token = Object.freeze({}) as FuseRevision;
      revisions.set(token, { node, ino: node.ino, revision: node.revision });
      revisionCache.set(node, token);
      return token;
    };
    const identityDomain = Object.freeze({});
    const stat = (node: MemoryNode): FuseStat => ({
      revision: revision(node),
      ...(Number.isSafeInteger(node.revision) ? { changeVersion: BigInt(node.revision) } : {}),
      type: node.type,
      identityDomain, conditionalRemoval: node.type === "directory", treeRemoval: node.type === "directory", treeCleanup: node.type === "directory", anonymousFiles: node.type === "directory", atomicPublication: node.type === "directory", preserveIdentityPublication: true, permissions: true, dev: 0n, ino: BigInt(node.ino), uid: 0, gid: 0,
      filesystemType: "memory", ioBlockSize: BigInt(preferredIoBlockSize), preferredIoBlockSize: 4096n,
      size: BigInt(node.type === "file" ? node.byteLength : node.type === "symlink" ? encoder.encode(node.target).length : 0),
      nlink: BigInt(node.type === "directory" && node.nlink !== 0 ? 2 + node.entries.directoryCount : node.nlink), mode: node.mode,
      atimeNs: node.atimeNs,
      mtimeNs: node.mtimeNs,
      ctimeNs: node.ctimeNs,
      birthtimeNs: node.birthtimeNs,
    });
    const retire = (ino: FuseInode, retained: Inode): void => {
      if (ino !== root && retained.lookups === 0 && retained.handles === 0 && retained.operations === 0) {
        inodes.delete(ino);
        identities.delete(retained.node);
      }
      this.releaseNode(retained.node);
    };
    const retain = (node: MemoryNode): FuseEntry => {
      let ino = identities.get(node);
      if (ino === undefined) {
        ino = Object.freeze({}) as FuseInode;
        identities.set(node, ino);
        inodes.set(ino, { node, lookups: 0, handles: 0, operations: 0 });
      }
      inodes.get(ino)!.lookups++;
      node.references++;
      return { ino, attr: stat(node) };
    };
    const component = (bytes: Uint8Array, syscall: string): string => {
      if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.includes(0) || bytes.includes(47)) return fail("EINVAL", syscall);
      if (bytes.length > 255) return fail("ENAMETOOLONG", syscall);
      let name: string;
      try { name = decoder.decode(bytes); } catch { return fail("ENOTSUP", syscall); }
      if (name === "." || name === "..") return fail("EINVAL", syscall);
      return name;
    };
    const checkMutation = (options: FuseMutationOptions, syscall: string): void => {
      this._metadataRevision = undefined;
      const signal = options.signal;
      signal?.throwIfAborted();
      (options as FuseMutationOptions & { [fuseCommitGuard]?: () => void })[fuseCommitGuard]?.();
      signal?.throwIfAborted();
      if (options.entries !== undefined && !Array.isArray(options.entries)) return fail("EINVAL", syscall);
      for (const binding of options.entries ?? []) {
        const parent = inode(binding.parent, syscall).node, name = component(binding.name, syscall);
        if (parent.type !== "directory" || !parent.nlink) return fail("EAGAIN", syscall);
        this.permission(parent, 1, syscall, name);
        const current = parent.entries.get(name);
        if (binding.expected === undefined) return fail("EINVAL", syscall);
        if (binding.expected === null && current) return fail("EAGAIN", syscall);
        checkExpected(current, binding.expected, syscall);
      }
      if (options.ancestors !== undefined && !Array.isArray(options.ancestors)) return fail("EINVAL", syscall);
      for (const binding of options.ancestors ?? []) {
        const parent = inode(binding.parent, syscall).node, node = inode(binding.ino, syscall).node;
        const name = component(binding.name, syscall);
        if (parent.type !== "directory" || !parent.nlink || parent.entries.get(name) !== node) return fail("EAGAIN", syscall);
        this.permission(parent, 1, syscall, name);
      }
    };
    const checkExpected = (current: MemoryNode | undefined, expected: FuseRevision | null | undefined, syscall: string): void => {
      if (expected === undefined) return;
      const receipt = expected === null ? undefined : revisions.get(expected);
      if (expected === null ? current !== undefined : !receipt || !current || receipt.node !== current
        || receipt.ino !== current.ino || receipt.revision !== current.revision || !Number.isSafeInteger(current.revision)) return fail(expected === null ? "EEXIST" : "EAGAIN", syscall);
    };
    const location = (parent: FuseInode, bytes: Uint8Array, syscall: string, options: FuseMutationOptions): Location => {
      checkMutation(options, syscall);
      const directory = inode(parent, syscall).node;
      options.signal?.throwIfAborted();
      const name = component(bytes, syscall);
      if (directory.type !== "directory") return fail("ENOTDIR", syscall);
      if (!directory.nlink) return fail("ENOENT", syscall);
      const node = directory.entries.get(name);
      this.permission(directory, syscall === "create" && node ? 1 : 3, syscall, name);
      return { parent: directory, name, path: name, node };
    };
    const backupLocation = (target: Location, expected: FuseRevision | null | undefined, backup: FusePublicationBackup | undefined, syscall: string): Location | undefined => {
      if (!backup) return undefined;
      if (expected == null || backup.expected === undefined || backup.rename !== undefined && typeof backup.rename !== "boolean") return fail("EINVAL", syscall);
      const saved = location(backup.parent, backup.name, syscall, backup);
      if (!backup.rename && saved.parent !== target.parent) return fail("ENOTSUP", syscall);
      if (saved.parent === target.parent && saved.name === target.name) return fail("EINVAL", syscall);
      checkExpected(saved.node, backup.expected, syscall);
      if (saved.node?.type === "directory") return fail("EISDIR", syscall);
      return saved;
    };
    const installReplacement = (target: Location, replacement: MemoryNode, backup: Location | undefined, saved: MemoryNode | undefined): void => {
      if (backup) backup.parent.entries.set(backup.name, saved!);
      try { target.parent.entries.set(target.name, replacement); }
      catch (error) {
        if (backup) {
          if (backup.node) backup.parent.entries.set(backup.name, backup.node);
          else backup.parent.entries.delete(backup.name);
        }
        throw error;
      }
    };
    const finishReplacement = (target: Location, backup: Location | undefined, displaced: boolean): void => {
      const changed = (node: MemoryNode, unlink: boolean): void => {
        if (unlink) node.nlink--;
        node.ctimeNs = BigInt(Date.now()) * 1000000n;
        node.revision = Math.min(Number.MAX_SAFE_INTEGER + 1, node.revision + 1);
        this.releaseNode(node);
      };
      if (target.node) changed(target.node, !displaced);
      if (backup?.node) changed(backup.node, true);
      if (backup && backup.parent !== target.parent) this.changed(backup.parent);
    };
    const checkOutput = (ownership: OutputOwnership | undefined, node: MemoryNode, syscall: string): void => {
      if (ownership && (!ownership.target.parent.nlink || ownership.target.parent.entries.get(ownership.target.name) !== node
        || node.revision !== ownership.revision || !Number.isSafeInteger(node.revision))) fail("EAGAIN", syscall);
    };
    const treeCleanup = (target: Location, node: MemoryNode, expected?: { revision: number }): FuseTreeCleanup => {
        target.parent.references++; node.references++;
        let retiring: Promise<void> | undefined, removing = false;
        const retire = (remove: boolean, controls: FsOptions = {}): Promise<void> => {
          if (retiring) return remove && !removing ? Promise.reject(new FsError("EBADF")) : retiring;
          removing = remove;
          treeCleanups.delete(cleanup);
          retiring = Promise.resolve().then(() => {
            if (!remove) return;
            checkMutation(controls, "removeTree");
            if (!target.parent.nlink || target.parent.entries.get(target.name) !== node) return fail("EAGAIN", "removeTree");
            if (expected !== undefined && (node.revision !== expected.revision || !Number.isSafeInteger(node.revision))) return fail("EAGAIN", "removeTree");
            this.removeLocation(target, target.name, "removeTree", true);
          }).finally(() => {
            target.parent.references--; node.references--;
            this.releaseNode(node); this.releaseNode(target.parent);
          });
          pending.add(retiring);
          void retiring.then(() => pending.delete(retiring!), () => pending.delete(retiring!));
          return retiring;
        };
        const cleanup: FuseTreeCleanup = { remove: controls => retire(true, controls), close: () => retire(false) };
        treeCleanups.set(cleanup, node);
        return cleanup;
    };
    const core: FuseFileSystem = {
      root,
      destroy: () => {
        if (destruction) return destruction;
        closed = true;
        publicationAbort.abort(new FsError("EBADF"));
        destruction = Promise.resolve().then(async () => {
          await Promise.allSettled([...pending]);
          this.ledger.release(0, handles.size + directories.size);
          for (const opened of handles.values()) opened.snapshot?.allocation.release();
          for (const [fh, owners] of lockOwners) for (const owner of owners) this.locks.release(handles.get(fh)!.inode.node, owner);
          lockOwners.clear();
          handles.clear();
          directories.clear();
          let failure = suppressedCleanup;
          for (const restore of modeRestores) {
            try { await restore.restore(); } catch (reason) { failure ??= { reason }; }
          }
          for (const cleanup of treeCleanups.keys()) {
            try { await cleanup.remove(); }
            catch (reason) { failure ??= { reason }; }
          }
          for (const [ino, retained] of inodes) {
            inodes.delete(ino);
            identities.delete(retained.node);
            retained.node.references -= retained.lookups + retained.handles;
            retained.lookups = retained.handles = 0;
            try { this.releaseNode(retained.node); }
            catch (reason) { failure ??= { reason }; }
          }
          if (--this.views === 0) this.releaseContents();
          if (failure) throw failure.reason;
        });
        return destruction;
      },
      pathLimits: { maxPathBytes: this.ledger.limits.maxPathBytes, maxPathComponents: this.ledger.limits.maxPathComponents },
      lookup: async (parent, bytes, options = {}) => {
        const directory = inode(parent, "lookup").node;
        options.signal?.throwIfAborted();
        if (directory.type !== "directory") return fail("ENOTDIR", "lookup");
        if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.includes(0) || bytes.includes(47)) return fail("EINVAL", "lookup");
        if (bytes.length > 255) return fail("ENAMETOOLONG", "lookup");
        let name: string;
        try { name = decoder.decode(bytes); } catch { return fail("ENOTSUP", "lookup"); }
        if (name === "." || name === "..") return fail("EINVAL", "lookup");
        if (Reflect.get(options, fuseQuotaCensus) !== true) this.permission(directory, 1, "lookup", name);
        const node = directory.entries.get(name);
        if (!node) return fail("ENOENT", "lookup");
        return retain(node);
      },
      create: async (parent, bytes, options) => {
        if (options.synchronization !== undefined && options.synchronization !== "data" && options.synchronization !== "all") return fail("EINVAL", "create");
        const target = location(parent, bytes, "create", options);
        checkExpected(target.node, options.expected, "create");
        if (options.ownCleanup !== undefined && typeof options.ownCleanup !== "boolean") return fail("EINVAL", "create");
        const { flag, access = "write" } = options;
        if (!["w", "wx", "a", "ax"].includes(flag) || !["read", "write", "readwrite"].includes(access)) return fail("EINVAL", "create");
        const mode = this.mode(options.mode, 0o666, "create", target.name);
        let node = target.node;
        if (node && (flag === "wx" || flag === "ax")) return fail("EEXIST", "create");
        if (node?.type === "symlink") return fail("ELOOP", "create");
        if (node && node.type !== "file") return fail("EISDIR", "create");
        const creation = !node ? "created" : flag === "w" ? "truncated" : "opened";
        if (node) this.permission(node, (access === "read" ? 4 : access === "write" ? 2 : 6) | (flag === "w" ? 2 : 0), "create", target.name);
        this.ledger.reserve(0, 1, "create", target.name);
        try {
          if (node) {
            if (flag === "w") this.resizeNode(node, 0, "create", target.name);
          } else {
            node = this.addNode(target.parent, target.name, (): FileNode => {
              const allocation = new MemoryAllocation(new Uint8Array(), this.ledger);
              const meta = this.metadata(typeModes.file | mode);
              return new MemoryFileNode(meta.mode, meta.ino, meta.atimeNs, 0, allocation, allocation.data);
            }, "create", target.name);
          }
        } catch (error) { this.ledger.release(0, 1); throw error; }
        const entry = retain(node), retained = inodes.get(entry.ino)!;
        const fh = Object.freeze({}) as FuseFileHandle;
        const ownership = options.ownCleanup ? { target: { ...target, node }, revision: node.revision } : undefined;
        handles.set(fh, { ino: entry.ino, inode: retained, access, ...(ownership ? { ownership } : {}) });
        retained.handles++; node.references++;
        return { ...entry, fh, creation, ...(ownership ? { cleanup: treeCleanup(ownership.target, node, ownership) } : {}) };
      },
      createAnonymous: async (parent, mode, options = {}) => {
        checkMutation(options, "createAnonymous");
        const directory = inode(parent, "createAnonymous").node;
        options.signal?.throwIfAborted();
        if (directory.type !== "directory") return fail("ENOTDIR", "createAnonymous");
        if (!directory.nlink) return fail("ENOENT", "createAnonymous");
        const permissions = this.mode(mode, 0o600, "createAnonymous", "");
        this.permission(directory, 3, "createAnonymous", "");
        this.ledger.reserve(0, 2, "createAnonymous", "");
        let node: FileNode;
        try {
          const allocation = new MemoryAllocation(new Uint8Array(), this.ledger);
          node = new MemoryFileNode(typeModes.file | permissions, this.nextInode++, BigInt(Date.now()) * 1000000n, 0, allocation, allocation.data);
          node.nlink = 0;
          anonymous.add(node);
        } catch (error) { this.ledger.release(0, 2); throw error; }
        const entry = retain(node), retained = inodes.get(entry.ino)!;
        const fh = Object.freeze({}) as FuseFileHandle;
        handles.set(fh, { ino: entry.ino, inode: retained, access: "readwrite" });
        retained.handles++; node.references++;
        return { ...entry, fh, creation: "created" };
      },
      mkdir: async (parent, bytes, mode, options = {}) => {
        const target = location(parent, bytes, "mkdir", options);
        checkExpected(target.node, options.expected, "mkdir");
        if (options.ownCleanup !== undefined && typeof options.ownCleanup !== "boolean") return fail("EINVAL", "mkdir");
        const permissions = this.mode(mode, 0o777, "mkdir", target.name);
        const restoreMode = options.restoreMode === undefined ? undefined : this.mode(options.restoreMode, 0, "mkdir", target.name);
        const ancestors = restoreMode === undefined ? [] : (options.ancestors ?? []).map(binding => ({
          parent: inode(binding.parent, "mkdir").node as DirectoryNode, name: component(binding.name, "mkdir"),
          node: inode(binding.ino, "mkdir").node,
        }));
        const guard = (options as typeof options & { [fuseCommitGuard]?: () => void })[fuseCommitGuard];
        if (target.node) return fail("EEXIST", "mkdir");
        const node = this.addDirectoryNode(target.parent, target.name, permissions, "mkdir", target.name);
        this.directoryLocations.set(node, { parent: target.parent, name: target.name });
        const entry = retain(node);
        let modeRestore: FuseModeRestore | undefined;
        if (restoreMode !== undefined) {
          const held = new Set<MemoryNode>([node, ...ancestors.flatMap(binding => [binding.parent, binding.node])]);
          for (const retained of held) retained.references++;
          const originalMode = node.mode;
          let restoring: Promise<void> | undefined;
          modeRestore = { restore: () => {
            if (restoring) return restoring;
            modeRestores.delete(modeRestore!);
            restoring = Promise.resolve().then(() => {
              guard?.();
              for (const binding of ancestors) {
                if (!binding.parent.nlink || binding.parent.entries.get(binding.name) !== binding.node) fail("EAGAIN", "restoreMode");
                this.permission(binding.parent, 1, "restoreMode", binding.name);
              }
              if (node.mode !== originalMode) fail("EAGAIN", "restoreMode");
              memoryCaches.get(this.ledger)!.clearWrites();
              this._metadataRevision = undefined;
              node.mode = (node.mode & ~0o7777) | restoreMode;
              node.ctimeNs = BigInt(Date.now()) * 1000000n;
              node.revision = Math.min(Number.MAX_SAFE_INTEGER + 1, node.revision + 1);
            }).finally(() => {
              for (const retained of held) { retained.references--; this.releaseNode(retained); }
            });
            pending.add(restoring);
            void restoring.then(() => pending.delete(restoring!), () => pending.delete(restoring!));
            return restoring;
          } };
          modeRestores.add(modeRestore);
        }
        return { ...entry, ...(options.ownCleanup ? { cleanup: treeCleanup({ ...target, node }, node) } : {}),
          ...(modeRestore ? { modeRestore } : {}) };
      },
      unlink: async (parent, bytes, options = {}) => {
        const target = location(parent, bytes, "unlink", options);
        if (options.returnReceipt !== undefined && typeof options.returnReceipt !== "boolean") return fail("EINVAL", "unlink");
        if (options.expected !== undefined) {
          const receipt = revisions.get(options.expected), current = target.node;
          if (!receipt || !current || receipt.node !== current || receipt.ino !== current.ino
            || receipt.revision !== current.revision || !Number.isSafeInteger(current.revision)) return fail("EAGAIN", "unlink");
        }
        if (!target.node) return fail("ENOENT", "unlink");
        const node = target.node;
        node.references++;
        try {
          this.removeLocation(target, target.name, "unlink", false);
          if (options.returnReceipt) return { entry: stat(node), parent: stat(target.parent) };
        } finally { node.references--; this.releaseNode(node); }
      },
      rmdir: async (parent, bytes, options = {}) => {
        const target = location(parent, bytes, "rmdir", options);
        if (options.returnReceipt !== undefined && typeof options.returnReceipt !== "boolean") return fail("EINVAL", "rmdir");
        if (options.expected !== undefined) {
          const receipt = revisions.get(options.expected), current = target.node;
          if (!receipt || !current || receipt.node !== current || receipt.ino !== current.ino
            || receipt.revision !== current.revision || !Number.isSafeInteger(current.revision)) return fail("EAGAIN", "rmdir");
        }
        if (!target.node) return fail("ENOENT", "rmdir");
        if (target.node.type !== "directory") return fail("ENOTDIR", "rmdir");
        if (target.node.entries.size) return fail("ENOTEMPTY", "rmdir");
        const node = target.node;
        node.references++;
        try {
          this.removeLocation(target, target.name, "rmdir", true);
          if (options.returnReceipt) return { entry: stat(node), parent: stat(target.parent) };
        } finally { node.references--; this.releaseNode(node); }
      },
      prepareTreeCleanup: async (parent, bytes, ino, options = {}) => {
        const target = location(parent, bytes, "prepareTreeCleanup", options), node = inode(ino, "prepareTreeCleanup").node;
        if (target.node !== node) return fail("EAGAIN", "prepareTreeCleanup");
        if (node.type !== "directory") return fail("ENOTDIR", "prepareTreeCleanup");
        return treeCleanup(target, node);
      },
      checkEntries: async options => { checkMutation(options, "checkEntries"); },
      checkTreeCleanup: async (cleanup, ino, options = {}) => {
        options.signal?.throwIfAborted();
        const node = inode(ino, "checkTreeCleanup").node;
        if (treeCleanups.get(cleanup) !== node) return fail("EAGAIN", "checkTreeCleanup");
      },
      removeTree: async (parent, bytes, options) => {
        const target = location(parent, bytes, "removeTree", options);
        const receipt = revisions.get(options.expected), current = target.node;
        if (!receipt || !current || receipt.node !== current || receipt.ino !== current.ino
          || receipt.revision !== current.revision || !Number.isSafeInteger(current.revision)) return fail("EAGAIN", "removeTree");
        if (current.type !== "directory") return fail("ENOTDIR", "removeTree");
        this.removeLocation(target, target.name, "removeTree", true);
      },
      rename: async (parent, bytes, destination, newBytes, options = {}) => {
        if (options.noReplace !== undefined && typeof options.noReplace !== "boolean") return fail("EINVAL", "rename");
        const origin = location(parent, bytes, "rename", options);
        const target = location(destination, newBytes, "rename", options);
        const node = origin.node;
        if (!node) return fail("ENOENT", "rename");
        if (options.noReplace && target.node) return fail("EEXIST", "rename");
        if (target.node === node) return;
        if (node.type === "directory") {
          let ancestor = target.parent;
          while (ancestor !== this.root) {
            if (ancestor === node) return fail("EINVAL", "rename");
            const binding = this.directoryLocations.get(ancestor);
            if (!binding || binding.parent.entries.get(binding.name) !== ancestor) return fail("EAGAIN", "rename");
            ancestor = binding.parent;
          }
        }
        if (target.node) {
          if (node.type === "directory" && target.node.type !== "directory") return fail("ENOTDIR", "rename");
          if (node.type !== "directory" && target.node.type === "directory") return fail("EISDIR", "rename");
          if (target.node.type === "directory" && target.node.entries.size) return fail("ENOTEMPTY", "rename");
        }
        const growth = target.node ? 0 : (target.name.length - origin.name.length) * 2;
        this.ledger.reserve(Math.max(0, growth), 0, "rename", origin.name);
        try { target.parent.entries.set(target.name, node); }
        catch (error) { this.ledger.release(Math.max(0, growth), 0); throw error; }
        memoryCaches.get(this.ledger)!.clearWrites();
        origin.parent.entries.delete(origin.name);
        if (target.node) {
          this.ledger.release(origin.name.length * 2, 1);
          target.node.nlink--;
          target.node.ctimeNs = BigInt(Date.now()) * 1000000n;
          target.node.revision = Math.min(Number.MAX_SAFE_INTEGER + 1, target.node.revision + 1);
          this.releaseNode(target.node);
        } else if (growth < 0) this.ledger.release(-growth, 0);
        this.changed(origin.parent); this.changed(target.parent);
        node.ctimeNs = BigInt(Date.now()) * 1000000n;
        node.revision = Math.min(Number.MAX_SAFE_INTEGER + 1, node.revision + 1);
        if (node.type === "directory") this.directoryLocations.set(node, { parent: target.parent, name: target.name });
      },
      checkLink: async (sourceParent, sourceName, targetParent, targetName, options = {}) => {
        options.signal?.throwIfAborted();
        const source = inode(sourceParent, "checkLink").node;
        const name = component(sourceName, "checkLink");
        if (source.type !== "directory") return fail("ENOTDIR", "checkLink");
        if (!source.nlink) return fail("ENOENT", "checkLink");
        this.permission(source, 1, "checkLink", name);
        location(targetParent, targetName, "checkLink", options);
      },
      link: async (ino, parent, bytes, options = {}) => {
        if ("preserveIdentity" in options && options.preserveIdentity && options.backup?.rename) return fail("EINVAL", "link");
        const node = inode(ino, "link").node;
        const target = location(parent, bytes, "link", options);
        if (node.type === "directory") return fail("EPERM", "link");
        if (!node.nlink && !anonymous.has(node)) return fail("ENOENT", "link");
        checkExpected(target.node, options.expected, "link");
        if (target.node && options.expected === undefined) return fail("EEXIST", "link");
        if (target.node?.type === "directory") return fail("EISDIR", "link");
        const saved = backupLocation(target, options.expected, options.backup, "link");
        if (saved?.node === node) return fail("EINVAL", "link");
        if (!saved && target.node === node) return retain(node);
        const bytesNeeded = (target.node ? 0 : target.name.length * 2) + (saved && !saved.node ? saved.name.length * 2 : 0);
        const units = (target.node ? 0 : 1) + (saved && !saved.node ? 1 : 0);
        this.ledger.reserve(bytesNeeded, units, "link", target.name);
        let snapshot: FileNode | SymlinkNode | undefined;
        try {
          if (saved && !options.backup!.rename) snapshot = this.snapshotBackup(target.node as FileNode | SymlinkNode, "link", saved.name);
          installReplacement(target, node, saved, snapshot ?? target.node);
        } catch (error) {
          if (snapshot) { snapshot.nlink = 0; this.releaseNode(snapshot); } this.ledger.release(bytesNeeded, units); throw error; }
        finishReplacement(target, saved, options.backup?.rename === true);
        anonymous.delete(node);
        node.nlink++; node.ctimeNs = BigInt(Date.now()) * 1000000n;
        node.revision = Math.min(Number.MAX_SAFE_INTEGER + 1, node.revision + 1);
        this.changed(target.parent);
        return retain(node);
      },
      symlink: async (parent, bytes, targetBytes, options = {}) => {
        const target = location(parent, bytes, "symlink", options);
        if (!(targetBytes instanceof Uint8Array) || !targetBytes.length || targetBytes.includes(0)) return fail("EINVAL", "symlink");
        let link: string;
        try { link = decoder.decode(targetBytes); } catch { return fail("ENOTSUP", "symlink"); }
        this.validatePath(link, "symlink");
        if (target.node) return fail("EEXIST", "symlink");
        return retain(this.addNode(target.parent, target.name, (): SymlinkNode => ({
          ...this.metadata(typeModes.symlink | 0o777), type: "symlink", target: link,
        }), "symlink", target.name, link.length * 2));
      },
      publish: async (parent, bytes, source, options) => {
        if (options.remove !== undefined && !Array.isArray(options.remove)) return fail("EINVAL", "publish");
        checkMutation(options, "publish");
        if (options.backup) checkMutation(options.backup, "publish");
        options = { ...options, ...(options.backup === undefined ? {} : { backup: { ...options.backup, name: new Uint8Array(options.backup.name), ...(options.backup.entries === undefined ? {} : { entries: options.backup.entries.map(entry => ({ ...entry, name: new Uint8Array(entry.name) })) }), ...(options.backup.ancestors === undefined ? {} : { ancestors: options.backup.ancestors.map(binding => ({ ...binding, name: new Uint8Array(binding.name) })) }) } }), ...(options.ancestors === undefined ? {} : { ancestors: options.ancestors.map(binding => ({ ...binding, name: new Uint8Array(binding.name) })) }) };
        options = { ...options,
          ...(options.entries === undefined ? {} : { entries: options.entries.map(entry => ({...entry, name: entry.name.slice()})) }),
          ...(options.remove === undefined ? {} : { remove: options.remove.map(entry => ({...entry, name: entry.name.slice()})) }),
        };
        const target = location(parent, bytes, "publish", options);
        const removals = () => {
          checkMutation({ ...options, entries: options.remove ?? [] }, "publish");
          const targets = (options.remove ?? []).map(binding => location(binding.parent, binding.name, "publish", options));
          const names = new Map<DirectoryNode, Set<string>>();
          for (const entry of targets) {
            const seen = names.get(entry.parent) ?? new Set<string>();
            if (entry.parent === target.parent && entry.name === target.name
              || seen.has(entry.name)) return fail("EINVAL", "publish");
            seen.add(entry.name); names.set(entry.parent, seen);
            if (entry.node && entry.node.type !== "file" && entry.node.type !== "symlink") return fail("EINVAL", "publish");
          }
          return targets;
        };
        if (options.backup && options.remove?.length) return fail("ENOTSUP", "publish");
        removals();
        const { expected, maxBytes = Infinity } = options;
        if (options.ownCleanup !== undefined && typeof options.ownCleanup !== "boolean") return fail("EINVAL", "publish");
        const mode = this.mode(options.mode, 0o666, "publish", target.name);
        const atimeNs = publicationTime(options.atimeNs), mtimeNs = publicationTime(options.mtimeNs);
        if (options.preserveIdentity !== undefined && typeof options.preserveIdentity !== "boolean") return fail("EINVAL", "publish");
        const preserveIdentity = options.preserveIdentity === true;
        if (preserveIdentity && (expected === null || target.node?.type !== "file")) return fail("EINVAL", "publish");
        if (maxBytes !== Infinity && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) return fail("EINVAL", "publish");
        const receipt = expected === null ? undefined : revisions.get(expected);
        if (expected !== null && !receipt) return fail("EAGAIN", "publish");
        const backup = options.backup;
        if (backup && preserveIdentity) return fail("EINVAL", "publish");
        if (backup) {
          checkExpected(target.node, expected, "publish");
          if (target.node?.type !== "file" && target.node?.type !== "symlink") return fail("EINVAL", "publish");
          backupLocation(target, expected, backup, "publish");
        }
        this.ledger.reserve(0, 1, "publish", target.name);
        const pins = new Set([parent, ...backup ? [backup.parent] : []]);
        for (const controls of [options, backup]) {
          for (const guard of controls?.ancestors ?? []) { pins.add(guard.parent); pins.add(guard.ino); }
          for (const guard of controls?.entries ?? []) pins.add(guard.parent);
        }
        for (const guard of options.remove ?? []) pins.add(guard.parent);
        for (const ino of pins) { const held = inodes.get(ino)!; held.operations++; held.node.references++; }
        let finish!: () => void;
        const operation = new Promise<void>(resolve => { finish = resolve; });
        pending.add(operation);
        const chunks: MemoryAllocation[] = [];
        let allocation: MemoryAllocation | undefined;
        let backupNode: FileNode | SymlinkNode | undefined;
        let length = 0;
        let failed = false;
        let published: FuseEntry & {readonly cleanup?: FuseTreeCleanup};
        let cleanup: { reason: unknown } | undefined;
        let cancellation: AbortSignalScope | undefined;
        try {
          cancellation = options.signal || backup?.signal ? composeAbortSignals([options.signal, backup?.signal, publicationAbort.signal].filter((item): item is AbortSignal => item !== undefined)) : undefined;
          const signal = cancellation?.signal ?? publicationAbort.signal;
          for await (const chunk of readBytes(source, signal)) {
            if (closed) return fail("EBADF", "publish");
            if (chunk.length > maxBytes - length) return fail("EFBIG", "publish");
            this.ledger.fileSize(length + chunk.length, "publish", target.name);
            chunks.push(this.bytes(chunk, "publish", target.name));
            length += chunk.length;
          }
          if (closed) return fail("EBADF", "publish");
          signal?.throwIfAborted();
          if (!target.parent.nlink) return fail("ENOENT", "publish");
          checkMutation(options, "publish");
          this.permission(target.parent, 3, "publish", target.name);
          const current = target.parent.entries.get(target.name);
          if (expected === null ? current !== undefined : !current || receipt!.node !== current || receipt!.ino !== current.ino
            || receipt!.revision !== current.revision || !Number.isSafeInteger(current.revision)) return fail(expected === null ? "EEXIST" : "EAGAIN", "publish");
          if (current && current.type !== "file" && current.type !== "symlink") return fail("EINVAL", "publish");
          if (preserveIdentity) {
            if (current?.type !== "file") return fail("EINVAL", "publish");
            this.permission(current, 2, "publish", target.name);
          }
          const backupTarget = backupLocation(target, expected, backup, "publish");
          const removed = removals();
          if (backupTarget && !backup?.rename) backupNode = this.snapshotBackup(current as FileNode | SymlinkNode, "publish", backupTarget.name);
          this.admitSize(!backup && current?.type === "file" && (preserveIdentity || current.nlink === 1 && current.references === 0) ? current : undefined, length, "publish", target.name);
          allocation = chunks.length === 1 ? chunks.pop()! : this.allocate(length, "publish", target.name);
          if (chunks.length) {
            let offset = 0;
            for (const chunk of chunks) { allocation.data.set(chunk.data, offset); offset += chunk.data.length; }
          }
          let node: FileNode;
          if (preserveIdentity && current?.type === "file") {
            node = current;
            this.replaceData(node, allocation, length);
            allocation = undefined;
            this.changed(node);
            if (options.mode !== undefined) node.mode = typeModes.file | mode;
          } else {
            const reservedBytes = (current ? 0 : target.name.length * 2) + (backupTarget && !backupTarget.node ? backupTarget.name.length * 2 : 0);
            const reservedNodes = (current ? 1 : 2) + (backupTarget && !backupTarget.node ? 1 : 0);
            this.ledger.reserve(reservedBytes, reservedNodes, "publish", target.name);
            node = new MemoryFileNode(typeModes.file | mode, this.nextInode++, BigInt(Date.now()) * 1000000n, length, allocation);
            try {
              installReplacement(target, node, backupTarget, backup?.rename ? current : backupNode);
            } catch (error) {
              this.ledger.release(reservedBytes, reservedNodes); throw error;
            }
            backupNode = undefined;
            allocation = undefined;
            this.totalBytes += length;
            finishReplacement({ ...target, node: current }, backupTarget, backup?.rename === true);
          }
          if (atimeNs !== undefined) node.atimeNs = atimeNs;
          if (mtimeNs !== undefined) node.mtimeNs = mtimeNs;
          memoryCaches.get(this.ledger)!.clearWrites();
          this.changed(target.parent);
          for (const companion of removed) if (companion.node) this.removeLocation(companion, companion.name, "publish", false);
          published = options.ownCleanup ? {...retain(node), cleanup: treeCleanup({...target, node}, node, {revision: node.revision})} : retain(node);
        } catch (error) { failed = true; throw error; }
        finally {
          if (backupNode) { backupNode.nlink = 0; this.releaseNode(backupNode); }
          for (const chunk of allocation ? [...chunks, allocation] : chunks) {
            try { chunk.release(); } catch (reason) { cleanup ??= { reason }; }
          }
          this.ledger.release(0, 1);
          for (const ino of pins) {
            const held = inodes.get(ino)!;
            held.operations--; held.node.references--;
            try { retire(ino, held); } catch (reason) { cleanup ??= { reason }; }
          }
          cancellation?.dispose();
          pending.delete(operation); finish();
          if (cleanup && failed) suppressedCleanup ??= cleanup;
        }
        if (cleanup) throw cleanup.reason;
        return published;
      },
      publishBatch: async (files, options = {}) => {
        if (closed) return fail("EBADF", "publishBatch");
        if (!Array.isArray(files)) return fail("EINVAL", "publishBatch");
        checkMutation(options, "publishBatch");
        if ("backup" in options || "ownCleanup" in options || "preserveIdentity" in options || "remove" in options) return fail("ENOTSUP", "publishBatch");
        options = { ...options,
          ...(options.entries === undefined ? {} : { entries: options.entries.map(binding => ({ ...binding, name: binding.name.slice() })) }),
          ...(options.ancestors === undefined ? {} : { ancestors: options.ancestors.map(binding => ({ ...binding, name: binding.name.slice() })) }),
        };
        const names = new Map<DirectoryNode, Set<string>>();
        const prepared = Array.from(files, (file: FuseBatchFile) => {
          if (!file || typeof file !== "object" || file.expected === undefined
            || !file.source || typeof file.source[Symbol.asyncIterator] !== "function") return fail("EINVAL", "publishBatch");
          if ("backup" in file || "ownCleanup" in file || "preserveIdentity" in file || "remove" in file) return fail("ENOTSUP", "publishBatch");
          const { parent, source, expected, maxBytes = Infinity } = file;
          const target = location(parent, file.name, "publishBatch", options);
          const seen = names.get(target.parent) ?? new Set<string>();
          if (seen.has(target.name)) return fail("EINVAL", "publishBatch");
          seen.add(target.name); names.set(target.parent, seen);
          checkExpected(target.node, expected, "publishBatch");
          if (target.node && target.node.type !== "file") return fail("EINVAL", "publishBatch");
          if (maxBytes !== Infinity && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) return fail("EINVAL", "publishBatch");
          return { parent, source, expected, maxBytes, target,
            mode: this.mode(file.mode, 0o666, "publishBatch", target.name),
            atimeNs: publicationTime(file.atimeNs), mtimeNs: publicationTime(file.mtimeNs),
            chunks: [] as MemoryAllocation[], allocation: undefined as MemoryAllocation | undefined, length: 0,
          };
        });
        const held = new Map(prepared.map(file => [file.parent, inode(file.parent, "publishBatch")]));
        this.ledger.reserve(0, prepared.length, "publishBatch", "");
        for (const retained of held.values()) { retained.operations++; retained.node.references++; }
        let finish!: () => void;
        const operation = new Promise<void>(resolve => { finish = resolve; });
        pending.add(operation);
        let cancellation: AbortSignalScope | undefined;
        let failed = false, cleanup: { reason: unknown } | undefined;
        let published: FuseEntry[];
        try {
          cancellation = options.signal ? composeAbortSignals([options.signal, publicationAbort.signal]) : undefined;
          const signal = cancellation?.signal ?? publicationAbort.signal;
          for (const file of prepared) {
            for await (const chunk of readBytes(file.source, signal)) {
              if (closed) return fail("EBADF", "publishBatch");
              if (chunk.length > file.maxBytes - file.length) return fail("EFBIG", "publishBatch");
              this.ledger.fileSize(file.length + chunk.length, "publishBatch", file.target.name);
              file.chunks.push(this.bytes(chunk, "publishBatch", file.target.name));
              file.length += chunk.length;
            }
            file.allocation = file.chunks.length === 1 ? file.chunks.pop()! : this.allocate(file.length, "publishBatch", file.target.name);
            let offset = 0;
            for (const chunk of file.chunks) { file.allocation.data.set(chunk.data, offset); offset += chunk.data.length; chunk.release(); }
            file.chunks.length = 0;
          }
          // No awaits: all guards and aggregate reservations precede installation.
          if (closed) return fail("EBADF", "publishBatch");
          signal.throwIfAborted();
          checkMutation(options, "publishBatch");
          let bytes = 0, units = 0, added = 0;
          const replaced = new Map<FileNode, number>();
          for (const file of prepared) {
            const target = file.target;
            if (!target.parent.nlink) return fail("ENOENT", "publishBatch");
            this.permission(target.parent, 3, "publishBatch", target.name);
            target.node = target.parent.entries.get(target.name);
            checkExpected(target.node, file.expected, "publishBatch");
            if (target.node && target.node.type !== "file") return fail("EINVAL", "publishBatch");
            if (target.node) replaced.set(target.node, (replaced.get(target.node) ?? 0) + 1);
            else bytes += target.name.length * 2;
            units += target.node ? 1 : 2;
            added += file.length;
          }
          let reclaimed = 0;
          for (const [node, links] of replaced) if (!node.references && links === node.nlink) reclaimed += node.byteLength;
          if (added - reclaimed > (this.ledger.limits.maxBytes ?? Infinity) - this.totalBytes) return fail("ENOSPC", "publishBatch");
          this.ledger.reserve(bytes, units, "publishBatch", "");
          const created: FileNode[] = [];
          try {
            for (const file of prepared) {
              const node = new MemoryFileNode(typeModes.file | file.mode, this.nextInode++, BigInt(Date.now()) * 1000000n, file.length, file.allocation!);
              if (file.atimeNs !== undefined) node.atimeNs = file.atimeNs;
              if (file.mtimeNs !== undefined) node.mtimeNs = file.mtimeNs;
              created.push(node);
            }
            for (let index = 0; index < prepared.length; index++) {
              const { target } = prepared[index]!;
              target.parent.entries.set(target.name, created[index]!);
            }
          } catch (error) {
            for (const { target } of prepared) {
              if (target.node) target.parent.entries.set(target.name, target.node);
              else target.parent.entries.delete(target.name);
            }
            this.ledger.release(bytes, units);
            throw error;
          }
          this.totalBytes += added;
          for (const file of prepared) {
            file.allocation = undefined;
            const current = file.target.node;
            if (current) {
              current.nlink--;
              current.ctimeNs = BigInt(Date.now()) * 1000000n;
              current.revision = Math.min(Number.MAX_SAFE_INTEGER + 1, current.revision + 1);
              this.releaseNode(current);
            }
          }
          memoryCaches.get(this.ledger)!.clearWrites();
          for (const parent of names.keys()) this.changed(parent);
          published = created.map(retain);
        } catch (error) { failed = true; throw error; }
        finally {
          for (const file of prepared) for (const chunk of file.allocation ? [...file.chunks, file.allocation] : file.chunks) {
            try { chunk.release(); } catch (reason) { cleanup ??= { reason }; }
          }
          this.ledger.release(0, prepared.length);
          for (const [parent, retained] of held) {
            retained.operations--; retained.node.references--;
            try { retire(parent, retained); } catch (reason) { cleanup ??= { reason }; }
          }
          cancellation?.dispose(); pending.delete(operation); finish();
          if (cleanup && failed) suppressedCleanup ??= cleanup;
        }
        if (cleanup) throw cleanup.reason;
        return published;
      },
      publishSymlink: async (parent, bytes, targetBytes, options) => {
        if ("preserveIdentity" in options && options.preserveIdentity) return fail(options.backup?.rename ? "EINVAL" : "ENOTSUP", "publishSymlink");
        if (options.ownCleanup || options.remove?.length) return fail("ENOTSUP", "publishSymlink");
        const target = location(parent, bytes, "publishSymlink", options);
        if (!(targetBytes instanceof Uint8Array) || !targetBytes.length || targetBytes.includes(0)) return fail("EINVAL", "publishSymlink");
        let link: string;
        try { link = decoder.decode(targetBytes); } catch { return fail("ENOTSUP", "publishSymlink"); }
        this.validatePath(link, "publishSymlink");
        const mode = this.mode(options.mode, 0o777, "publishSymlink", target.name);
        const atimeNs = publicationTime(options.atimeNs), mtimeNs = publicationTime(options.mtimeNs);
        const { expected, maxBytes = Infinity } = options;
        if (maxBytes !== Infinity && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) return fail("EINVAL", "publishSymlink");
        if (targetBytes.length > maxBytes) return fail("EFBIG", "publishSymlink");
        const receipt = expected === null ? undefined : revisions.get(expected), current = target.node;
        if (expected === null ? current !== undefined : !receipt || !current || receipt.node !== current
          || receipt.ino !== current.ino || receipt.revision !== current.revision || !Number.isSafeInteger(current.revision)) return fail(expected === null ? "EEXIST" : "EAGAIN", "publishSymlink");
        if (current && current.type !== "file" && current.type !== "symlink") return fail("EINVAL", "publishSymlink");
        const saved = backupLocation(target, expected, options.backup, "publishSymlink");
        const reservedBytes = (current ? 0 : target.name.length * 2) + link.length * 2 + (saved && !saved.node ? saved.name.length * 2 : 0);
        const units = (current ? 1 : 2) + (saved && !saved.node ? 1 : 0);
        this.ledger.reserve(reservedBytes, units, "publishSymlink", target.name);
        const node: SymlinkNode = { ...this.metadata(typeModes.symlink | mode), type: "symlink", target: link };
        if (atimeNs !== undefined) node.atimeNs = atimeNs;
        if (mtimeNs !== undefined) node.mtimeNs = mtimeNs;
        let snapshot: FileNode | SymlinkNode | undefined;
        try {
          if (saved && !options.backup!.rename) snapshot = this.snapshotBackup(current as FileNode | SymlinkNode, "publishSymlink", saved.name);
          installReplacement(target, node, saved, snapshot ?? current);
        } catch (error) {
          if (snapshot) { snapshot.nlink = 0; this.releaseNode(snapshot); } this.ledger.release(reservedBytes, units); throw error; }
        this.symlinkCount++;
        finishReplacement(target, saved, options.backup?.rename === true);
        memoryCaches.get(this.ledger)!.clearWrites();
        this.changed(target.parent);
        return retain(node);
      },
      forget: async (ino, count) => {
        const retained = inode(ino, "forget");
        if (!Number.isSafeInteger(count) || count < 0 || count > retained.lookups) return fail("EINVAL", "forget");
        retained.lookups -= count;
        retained.node.references -= count;
        retire(ino, retained);
      },
      access: async (ino, mask, options = {}) => {
      if (options.synchronization !== undefined && options.synchronization !== "data" && options.synchronization !== "all") return fail("EINVAL", "access");
        const node = inode(ino, "access").node;
        options.signal?.throwIfAborted();
        if (!Number.isInteger(mask) || mask < 0 || mask > 7) return fail("EINVAL", "access");
        this.permission(node, mask, "access", "");
        const growth = options.appendBytes;
        if (growth !== undefined) {
          if (typeof growth !== "bigint" || growth < 0n || growth > 0xffffffffffffffffn) return fail("EINVAL", "access");
          if (mask & 2) {
            const size = (node.type === "file" ? BigInt(node.byteLength) : 0n) + growth;
            if (size > BigInt(Number.MAX_SAFE_INTEGER)) return fail("EFBIG", "access");
            const file = node.type === "file" ? node : undefined;
            const length = Number(size);
            this.admitSize(file, length, "access", "");
            // A growth allocation coexists with the old buffer until commit.
            // Unshared spare capacity needs no additional retained bytes.
            if (!file || growth > 0n && (file.allocation.shared || length > file.allocation.data.byteLength)) {
              const copy = options.copyUp;
              if (copy) {
                if (node.type !== "directory" || !Array.isArray(copy.names) || copy.names.length === 0
                  || typeof copy.size !== "bigint" || copy.size < 0n || copy.size > size
                  || !Number.isSafeInteger(copy.chunks) || copy.chunks < 0 || (copy.size === 0n) !== (copy.chunks === 0)) return fail("EINVAL", "access");
                const names = copy.names.map(name => component(name, "access"));
                const nameBytes = names.reduce((sum, name) => sum + name.length * 2, 0);
                const copied = Number(copy.size);
                // Publication may retain source chunks alongside their joined
                // buffer. Growth retains the copied buffer until resize commits.
                const publication = copy.chunks > 1 ? nameBytes + copied * 2 : nameBytes + copied;
                const resize = nameBytes + copied + (length > copied ? length : 0);
                this.ledger.check(Math.max(publication, resize), names.length * 2 + 1, "access", "");
                const census = Reflect.get(options, fuseCopyUpCensus);
                if (census !== undefined && this.ledger.limits.maxMetadataUnits !== Infinity) {
                  // Quota scans retain a handle for every ancestor. Publication
                  // scans precede the leaf; resize scans include the whole copy.
                  const units = (names.length - (census === "publication" ? 1 : 0)) * 2;
                  let handles = names.length;
                  for (let parent = node; parent !== this.root;) {
                    const location = this.directoryLocations.get(parent);
                    if (!location) return fail("ENOENT", "access");
                    parent = location.parent; handles++;
                  }
                  this.ledger.check(0, units + handles, "access", "");
                  const pending: Array<{ node: DirectoryNode; handles: number }> = [{ node: this.root, handles: 1 }];
                  while (pending.length) {
                    const directory = pending.pop()!;
                    this.ledger.check(0, units + directory.handles, "access", "");
                    for (const child of directory.node.entries.values()) {
                      if (child.type === "directory") pending.push({ node: child, handles: directory.handles + 1 });
                    }
                  }
                }
              } else this.ledger.check(length, 0, "access", "");
            }
          }
        }
      },
      getattr: async (ino, fh, options = {}) => {
        const node = fh === undefined ? inode(ino, "getattr").node : handle(ino, fh, "getattr").node;
        options.signal?.throwIfAborted();
        const snapshot = fh === undefined ? undefined : handles.get(fh)!.snapshot;
        const attr = snapshot ? { ...snapshot.attr } : stat(node);
        if (options.expected !== undefined) {
          const expected = revisions.get(options.expected), actual = attr.revision && revisions.get(attr.revision);
          if (!actual) return fail("ENOTSUP", "getattr");
          if (!expected || expected.node !== actual.node || expected.ino !== actual.ino
            || expected.revision !== actual.revision || !Number.isSafeInteger(actual.revision)) return fail("EAGAIN", "getattr");
        }
        return attr;
      },
      getpath: async (ino, options = {}) => {
        let node = inode(ino, "getpath").node;
        options.signal?.throwIfAborted();
        if (node.type !== "directory") return fail("ENOTDIR", "getpath");
        const names: string[] = [];
        while (node !== this.root) {
          const location = this.directoryLocations.get(node);
          if (!location || location.parent.entries.get(location.name) !== node) return fail("ENOENT", "getpath");
          names.push(location.name); node = location.parent;
        }
        return new BytePath(encoder.encode("/" + names.reverse().join("/")));
      },
      fileInfo: async (ino, fh, options = {}) => {
        const node = handle(ino, fh, "fileInfo").node;
        options.signal?.throwIfAborted();
        return { seekable: node.type === "file", appendPosition: node.type === "file" };
      },
      probeRead: async (ino, fh, options = {}) => {
        handle(ino, fh, "probeRead");
        options.signal?.throwIfAborted();
        return "ready";
      },
      seekEnd: async (ino, fh, options = {}) => {
        const node = handle(ino, fh, "lseek").node;
        const snapshot = handles.get(fh)!.snapshot;
        options.signal?.throwIfAborted();
        if (node.type === "directory") return ext4HtreeEof64;
        if (node.type !== "file") return fail("EINVAL", "lseek");
        return BigInt(snapshot?.data.byteLength ?? node.byteLength);
      },
      open: async (ino, options = {}) => {
        if (options.synchronization !== undefined && options.synchronization !== "data" && options.synchronization !== "all") return fail("EINVAL", "open");
        const retained = inode(ino, "open");
        checkMutation(options, "open");
        options.signal?.throwIfAborted();
        const access = options.access ?? "read";
        if (!["read", "write", "readwrite"].includes(access)) return fail("EINVAL", "open");
        if (options.special !== undefined) return fail("ENOTSUP", "open");
        if (retained.node.type === "symlink") return fail("ELOOP", "open");
        if (retained.node.type === "directory" && access !== "read") return fail("EISDIR", "open");
        this.permission(retained.node, access === "read" ? 4 : access === "write" ? 2 : 6, "open", "");
        this.ledger.reserve(0, 1, "open", "");
        const fh = Object.freeze({}) as FuseFileHandle;
        handles.set(fh, { ino, inode: retained, access });
        retained.handles++;
        retained.node.references++;
        return fh;
      },
      setIoFlags: async (ino, fh, flags, options = {}) => {
        const node = handle(ino, fh, "setIoFlags").node;
        options.signal?.throwIfAborted();
        for (const flag of flags) {
          if (!["directory", "nolinks", "direct", "cio", "noatime", "nocache", "nonblock"].includes(flag)) return fail("EINVAL", "setIoFlags");
        }
        if (flags.has("directory") && node.type !== "directory") return fail("ENOTDIR", "setIoFlags");
        if (flags.has("nolinks") && stat(node).nlink! > 1n) return fail("EMLINK", "setIoFlags");
        // Reads/writes address volatile storage directly, with no cache or blocking device.
        if (flags.has("noatime")) handles.get(fh)!.noAtime = true;
      },
      readAll: async (ino, maxBytes, options = {}) => {
        const node = inode(ino, "readAll").node;
        options.signal?.throwIfAborted();
        if (node.type !== "file") return fail("ENOTSUP", "readAll");
        if (maxBytes !== Infinity && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) return fail("EINVAL", "readAll");
        this.permission(node, 4, "readAll", "");
        if (node.byteLength > maxBytes) return fail("EFBIG", "readAll");
        this._metadataRevision = undefined;
        node.atimeNs = BigInt(Date.now()) * 1000000n;
        return node.data.slice();
      },
      openSnapshot: async (ino, options = {}) => {
        const retained = inode(ino, "openSnapshot"), node = retained.node;
        options.signal?.throwIfAborted();
        if (node.type !== "file") return fail("ENOTSUP", "openSnapshot");
        this.permission(node, 4, "openSnapshot", "");
        this.ledger.reserve(0, 1, "openSnapshot", "");
        const snapshot = { allocation: node.allocation, data: node.data, attr: stat(node) };
        snapshot.allocation.retain();
        const fh = Object.freeze({}) as FuseFileHandle;
        handles.set(fh, { ino, inode: retained, access: "read", snapshot });
        retained.handles++;
        node.references++;
        return fh;
      },
      read: async (ino, fh, offset, size, options = {}) => {
        const node = handle(ino, fh, "read").node;
        if (handles.get(fh)!.access === "write") return fail("EBADF", "read");
        options.signal?.throwIfAborted();
        if (node.type !== "file") return fail("EISDIR", "read");
        if (typeof offset !== "bigint") return fail("EINVAL", "read");
        fileOffset(offset);
        if (!Number.isSafeInteger(size) || size < 0) return fail("EINVAL", "read");
        if (size === 0) return new Uint8Array();
        if (!handles.get(fh)!.noAtime) {
          this._metadataRevision = undefined;
          node.atimeNs = BigInt(Date.now()) * 1000000n;
        }
        const data = handles.get(fh)!.snapshot?.data ?? node.data;
        if (offset >= BigInt(data.byteLength)) return new Uint8Array();
        const start = Number(offset);
        return data.slice(start, start + Math.min(size, data.byteLength - start));
      },
      write: async (ino, fh, offset, bytes, options = {}) => {
        const node = handle(ino, fh, "write").node as FileNode;
        checkMutation(options, "write");
        options.signal?.throwIfAborted();
        if (handles.get(fh)!.access === "read") return fail("EBADF", "write");
        if (typeof offset !== "bigint" || !(bytes instanceof Uint8Array)) return fail("EINVAL", "write");
        fileOffset(offset);
        if (offset > BigInt(Number.MAX_SAFE_INTEGER)) return fail("EFBIG", "write");
        const ownership = handles.get(fh)!.ownership;
        checkOutput(ownership, node, "write");
        this.writeAt(node, bytes, Number(offset), "write", "");
        if (ownership) ownership.revision = node.revision;
        return bytes.length;
      },
      append: async (ino, fh, bytes, options = {}) => {
        const node = handle(ino, fh, "append").node as FileNode;
        checkMutation(options, "append");
        options.signal?.throwIfAborted();
        if (handles.get(fh)!.access === "read") return fail("EBADF", "append");
        if (!(bytes instanceof Uint8Array)) return fail("EINVAL", "append");
        const ownership = handles.get(fh)!.ownership;
        checkOutput(ownership, node, "append");
        this.writeAt(node, bytes, node.byteLength, "append", "");
        if (ownership) ownership.revision = node.revision;
        return { count: bytes.length, position: BigInt(node.byteLength) };
      },
      setattr: async (ino, changes, fh, options = {}) => {
        const node = (fh === undefined ? inode(ino, "setattr") : handle(ino, fh, "setattr")).node;
        const ownership = fh === undefined ? undefined : handles.get(fh)!.ownership;
        checkOutput(ownership, node, "setattr");
        checkMutation(options, "setattr");
        checkExpected(node, options.expected, "setattr");
        options.signal?.throwIfAborted();
        if (!changes || typeof changes !== "object" || Array.isArray(changes)) return fail("EINVAL", "setattr");
        const attributes = { ...changes };
        if (!Object.keys(attributes).length) return stat(node);
        for (const [key, value] of Object.entries(attributes)) {
          if (key === "size") {
            if (typeof value !== "bigint") return fail("EINVAL", "setattr");
            fileOffset(value);
            if (value > BigInt(Number.MAX_SAFE_INTEGER)) return fail("EFBIG", "setattr");
          } else if (key === "mode") {
            if (typeof value !== "number") return fail("EINVAL", "setattr");
            this.mode(value, 0, "setattr", "");
          }
          else if (key === "atimeNs" || key === "mtimeNs") {
            if (typeof value !== "bigint") return fail("EINVAL", "setattr");
          } else return fail("ENOTSUP", "setattr");
        }
        if (attributes.size !== undefined) {
          if (node.type !== "file") return fail(node.type === "directory" ? "EISDIR" : "EINVAL", "setattr");
          if (fh === undefined) this.permission(node, 2, "setattr", "");
          else if (handles.get(fh)!.access === "read") return fail("EBADF", "setattr");
          this.resizeNode(node, Number(attributes.size), "setattr", "");
        }
        if (attributes.mode !== undefined) {
          if (node.type === "directory") memoryCaches.get(this.ledger)!.clearWrites();
          node.mode = (node.mode & ~0o7777) | attributes.mode;
        }
        if (attributes.atimeNs !== undefined) node.atimeNs = attributes.atimeNs;
        if (attributes.mtimeNs !== undefined) node.mtimeNs = attributes.mtimeNs;
        node.ctimeNs = BigInt(Date.now()) * 1000000n;
        node.revision = Math.min(Number.MAX_SAFE_INTEGER + 1, node.revision + 1);
        if (ownership) ownership.revision = node.revision;
        return stat(node);
      },
      flush: async (ino, fh, options = {}) => {
        handle(ino, fh, "flush");
        options.signal?.throwIfAborted();
      },
      fsync: async (ino, fh, dataOnly, options = {}) => {
        handle(ino, fh, "fsync");
        options.signal?.throwIfAborted();
        if (typeof dataOnly !== "boolean") return fail("EINVAL", "fsync");
      },
      getlk: async (ino, fh, owner, lock, options = {}) => {
        const retained = handle(ino, fh, "getlk");
        options.signal?.throwIfAborted();
        validateLock(lock);
        if (lock.type === "unlock") return fail("EINVAL", "getlk");
        if (retained.node.type !== "file" || handles.get(fh)!.snapshot) return fail("ENOTSUP", "getlk");
        return this.locks.get(retained.node, owner, lock);
      },
      setlk: async (ino, fh, owner, lock, options = {}) => {
        const retained = handle(ino, fh, "setlk");
        options.signal?.throwIfAborted();
        validateLock(lock);
        const opened = handles.get(fh)!;
        if (retained.node.type !== "file" || opened.snapshot) return fail("ENOTSUP", "setlk");
        if (lock.type === "read" && opened.access === "write" || lock.type === "write" && opened.access === "read") return fail("EBADF", "setlk");
        if (this.locks.set(retained.node, owner, lock)) {
          let owners = lockOwners.get(fh);
          if (!owners) lockOwners.set(fh, owners = new Set());
          owners.add(owner);
        } else {
          for (const [handle, owners] of lockOwners) {
            if (handles.get(handle)!.inode.node !== retained.node) continue;
            owners.delete(owner);
            if (!owners.size) lockOwners.delete(handle);
          }
        }
      },
      releaseLocks: async (ino, fh, owner) => {
        const retained = handle(ino, fh, "releaseLocks");
        this.locks.release(retained.node, owner);
        for (const [handle, owners] of lockOwners) {
          if (handles.get(handle)!.inode.node !== retained.node) continue;
          owners.delete(owner);
          if (!owners.size) lockOwners.delete(handle);
        }
      },
      release: async (ino, fh) => {
        const retained = handle(ino, fh, "release");
        handles.get(fh)!.snapshot?.allocation.release();
        for (const owner of lockOwners.get(fh) ?? []) this.locks.release(retained.node, owner);
        lockOwners.delete(fh);
        handles.delete(fh);
        this.ledger.release(0, 1);
        retained.handles--;
        retained.node.references--;
        retire(ino, retained);
      },
      opendir: async (ino, options = {}) => {
        const retained = inode(ino, "opendir");
        options.signal?.throwIfAborted();
        if (retained.node.type !== "directory") return fail("ENOTDIR", "opendir");
        if (Reflect.get(options, fuseQuotaCensus) !== true) this.permission(retained.node, 4, "opendir", "");
        const generation = retained.node.entries._generation;
        if (!Number.isSafeInteger(generation)) return fail("ENOSPC", "opendir");
        this.ledger.reserve(0, 1, "opendir", "");
        const dh = Object.freeze({}) as FuseDirectoryHandle;
        directories.set(dh, { ino, inode: retained, generation });
        retained.handles++;
        retained.node.references++;
        return dh;
      },
      readdir: async (ino, dh, offset, maxEntries, options = {}) => {
        if (closed) return fail("EBADF", "readdir");
        const opened = directories.get(dh);
        if (!opened || opened.ino !== ino) return fail("EBADF", "readdir");
        options.signal?.throwIfAborted();
        if (typeof offset !== "bigint" || offset < 0n || offset > 0xffffffffffffffffn
          || !Number.isSafeInteger(maxEntries) || maxEntries < 0) return fail("EINVAL", "readdir");
        const entries = (opened.inode.node as DirectoryNode).entries;
        if (entries._generation !== opened.generation) return fail("EAGAIN", "readdir");
        if (offset > BigInt(entries._next)) return fail("EINVAL", "readdir");
        if (maxEntries === 0) return { entries: [], eof: false };
        const result: FuseDirectoryEntry[] = [];
        let position = Number(offset);
        while (position < entries._next && result.length < maxEntries) {
          const index = position++, node = entries._vals[index]!;
          if (node === DUMMY_POOL_FILE_NODE) continue;
          const name = entries._keys[index]!;
          const bytes = encoder.encode(name);
          if (bytes.length > 255) return fail("ENAMETOOLONG", "readdir");
          result.push({ name: bytes, type: node.type, nextOffset: BigInt(position) });
        }
        return { entries: result, eof: position >= entries._next };
      },
      fsyncdir: async (ino, dh, dataOnly, options = {}) => {
        const opened = directories.get(dh);
        if (closed || !opened || opened.ino !== ino) return fail("EBADF", "fsyncdir");
        options.signal?.throwIfAborted();
        if (typeof dataOnly !== "boolean") return fail("EINVAL", "fsyncdir");
      },
      releasedir: async (ino, dh) => {
        if (closed) return fail("EBADF", "releasedir");
        const opened = directories.get(dh);
        if (!opened || opened.ino !== ino) return fail("EBADF", "releasedir");
        directories.delete(dh);
        this.ledger.release(0, 1);
        opened.inode.handles--;
        opened.inode.node.references--;
        retire(ino, opened.inode);
      },
      readlink: async (ino, options = {}) => {
        const node = inode(ino, "readlink").node;
        options.signal?.throwIfAborted();
        if (node.type !== "symlink") return fail("EINVAL", "readlink");
        const target = encoder.encode(node.target);
        if (decoder.decode(target) !== node.target) return fail("ENOTSUP", "readlink");
        return target;
      },
    };
    Object.defineProperty(core, "metadataRevision", { get: () => closed ? undefined : (this._metadataRevision ??= {}) });
    registerFuseIdentity(core, ino => ({ domain: this.ledger, node: inode(ino, "sameInode").node, isolated: true }));
    registerFuseCensus(core, (queried, limits, options, admission) => {
      options.signal?.throwIfAborted();
      const size = (node: MemoryNode) => BigInt(node.type === "file" ? node.byteLength : node.type === "symlink" ? encoder.encode(node.target).length : 0);
      let census = this._cache.census;
      const stack: Array<{ node: DirectoryNode; entries: MapIterator<[string, MemoryNode]>; directories: Map<string, FuseCensusDirectories> }> = [];
      try {
        if (!census) {
          const counts = new Map<MemoryNode, bigint>();
          const directoryNames = new Map<string, FuseCensusDirectories>();
          const directoryEntries = new Map<FastDirectoryEntriesMap, number>();
          let total = 0n, remaining = limits.maxEntries;
          let names = 0, operations = 0, pages = 0, overlayPages = 0, depth = 0, fileNames = 0;
          const files = new Set<MemoryNode>(), directoryNodes = new Set<MemoryNode>();
          const ancestors = new Set<MemoryNode>();
          const enter = (node: DirectoryNode, directories: Map<string, FuseCensusDirectories>) => {
            if (ancestors.has(node)) return fail("ELOOP", "opendir");
            if (stack.length > limits.maxDepth) return fail("EFBIG", "opendir");
            if (!Number.isSafeInteger(node.entries._generation)) return fail("ENOSPC", "opendir");
            this.ledger.reserve(0, 1, "opendir", "");
            const children = node.entries;
            directoryEntries.set(children, (directoryEntries.get(children) ?? 0) + 1);
            // A full final page followed by deleted slots needs an empty EOF page.
            let last = children._next - 1;
            while (last >= 0 && children._vals[last] === DUMMY_POOL_FILE_NODE) last--;
            const count = Math.max(1, Math.ceil(children.size / 256))
              + (children.size > 0 && children.size % 256 === 0 && last + 1 < children._next ? 1 : 0);
            pages += count; overlayPages += Math.floor(children.size / 256) + 1;
            operations += 1 + count; directoryNodes.add(node);
            depth = Math.max(depth, stack.length);
            stack.push({ node, entries: node.entries.entries(), directories });
            ancestors.add(node);
            counts.set(node, (counts.get(node) ?? 0n) + 1n);
          };
          enter(this.root, directoryNames);
          while (stack.length) {
            options.signal?.throwIfAborted();
            const directory = stack[stack.length - 1]!, next = directory.entries.next();
            if (next.done) {
              stack.pop(); ancestors.delete(directory.node); this.ledger.release(0, 1);
              continue;
            }
            if (--remaining < 0) return fail("EFBIG", "readdir");
            names++; operations++;
            const [name, node] = next.value;
            if (node.type === "directory") {
              const children = new Map<string, FuseCensusDirectories>();
              directory.directories.set(name, children);
              enter(node, children);
            }
            else {
              fileNames++; files.add(node);
              total += size(node);
              counts.set(node, (counts.get(node) ?? 0n) + 1n);
            }
          }
          census = { total, counts, files: files.size, aliases: fileNames - files.size, directories: directoryNodes.size,
            names, operations, pages, overlayPages, depth, directoryNames, directoryEntries };
          this._cache.census = census;
        } else {
          if (census.names > limits.maxEntries || census.depth > limits.maxDepth) return undefined;
          // Replay the peak simultaneous directory reservation against today's
          // ledger: opening retained handles can exhaust it without a tree change.
          this.ledger.check(0, census.depth + 1, "opendir", "");
        }
        const nodes = new Map<MemoryNode, { size: bigint; count: bigint }>();
        const entries = new Map<FuseInode, { size: bigint; count: bigint }>();
        let total = census.total, operations = census.operations;
        for (const ino of queried) {
          const node = inode(ino, "getattr").node;
          let entry = nodes.get(node);
          if (!entry) {
            entry = { size: size(node), count: census.counts.get(node) ?? 0n };
            nodes.set(node, entry);
            if (!entry.count) total += entry.size;
          }
          entries.set(ino, entry);
        }
        const extraFiles = new Set<MemoryNode>();
        for (const [ino, count] of admission?.metadata ?? []) {
          operations += count;
          const node = inode(ino, "getattr").node;
          if (node.type !== "directory" && !census.counts.has(node)) extraFiles.add(node);
        }
        // Generic scans resolve each file identity when retained orphans need
        // grouping; memory's distinct node keys need no pairwise comparisons.
        if (extraFiles.size) operations += census.files + extraFiles.size;
        if (admission) {
          const target = inode(admission.target, "getattr").node;
          const targetFile = target.type !== "directory" && (census.counts.has(target) || extraFiles.has(target));
          operations += admission.directory ? census.directories : census.files + extraFiles.size - (targetFile ? 1 : 0);
        }
        const { names, aliases, pages, overlayPages } = census;
        return { total, entries, operations, names, aliases, orphans: extraFiles.size, pages, overlayPages, directories: census.directoryNames };
      } catch (error) {
        // Let the ordinary scan charge caller scopes up to a resource refusal.
        // Decorated traversal errors occur outside this trusted observation.
        if (error instanceof FsError && (error.code === "EFBIG" || error.code === "ENOSPC")) return undefined;
        throw error;
      } finally {
        this.ledger.release(0, stack.length);
      }
    });
    fuseAtomicInspections.set(core, {
      hasChildren: (ino, visible) => {
        const directory = inode(ino, "rmdir").node;
        if (directory.type !== "directory") return fail("ENOTDIR", "rmdir");
        for (const name of directory.entries.keys()) if (visible(name)) return true;
        return false;
      },
      getattr: ino => stat(inode(ino, "getattr").node),
      matches: (parent, bytes, ino) => {
        const directory = inode(parent, "lookup").node, name = component(bytes, "lookup");
        if (directory.type !== "directory") return fail("ENOTDIR", "lookup");
        this.permission(directory, 1, "lookup", name);
        return directory.entries.get(name) === inode(ino, "lookup").node;
      },
      lookup: (parent, bytes) => {
        const directory = inode(parent, "lookup").node, name = component(bytes, "lookup");
        if (directory.type !== "directory") return fail("ENOTDIR", "lookup");
        this.permission(directory, 1, "lookup", name);
        const node = directory.entries.get(name);
        return node ? stat(node) : undefined;
      },
    });
    return core;
  }
constructor(options: MemoryFileSystemOptions = {}, borrowedFiles?: Readonly<Record<string, Uint8Array>>,
  private readonly memoryBudget?: { reserve(bytes: number): () => void }) {
 this.ledger = new MemoryLedger(normalizeMemoryFileSystemLimits(options));
 this.locks = new MemoryFileLocks(this.ledger);
 if(this.ledger.hasInfiniteRetained && this.ledger.hasInfiniteFileBytes) replenishSharedMemoryPools();
 this._cache = new MemoryCache(); memoryCaches.set(this.ledger,this._cache);
 this.ledger.reserve(0,1,"mkdir","/"); this.root = this.directory(0o755);
 if (borrowedFiles) {
   const encoder = new TextEncoder(), decoder = new TextDecoder();
   for (const [path, data] of Object.entries(borrowedFiles)) {
     const names = path.slice(1).split("/");
     if (!path.startsWith("/") || path.includes("\0") || decoder.decode(encoder.encode(path)) !== path
         || names.some(name => !name || name === "." || name === "..") || !(data instanceof Uint8Array)) {
       this.fail("EINVAL", "create", path);
     }
     let parent = this.root;
     for (const name of names.slice(0, -1)) {
       const existing = parent.entries.get(name);
       if (existing && existing.type !== "directory") this.fail("ENOTDIR", "create", path);
       const directory = existing ?? this.addDirectoryNode(parent, name, 0o555, "mkdir", path);
       if (!existing) this.directoryLocations.set(directory, { parent, name });
       parent = directory;
     }
     const name = names.at(-1)!;
     if (parent.entries.has(name)) this.fail("EEXIST", "create", path);
     this.addNode(parent, name, () => new MemoryFileNode(typeModes.file | 0o444, this.nextInode++,
       BigInt(Date.now()) * 1000000n, data.byteLength,
       new MemoryAllocation(new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
         this.ledger, data.byteLength, true)), "create", path, data.byteLength);
   }
 }

}
private readonly locks: MemoryFileLocks;
private readonly root: DirectoryNode;
private views = 0;
private _metadataRevision: object | undefined;
private releaseContents(): void {
    // Views share a namespace. Only the last view owns its final teardown;
    // closing a mount or one sibling must leave the other owners' files intact.
    this._cache.clearWrites();
    const directories = [this.root];
    const nodes: MemoryNode[] = [];
    for (const directory of directories) {
      for (const [name, node] of directory.entries) {
        this.ledger.release(name.length * 2, 1);
        nodes.push(node);
        if (node.type === "directory") directories.push(node);
      }
      directory.entries.clear();
    }
    for (const node of nodes) {
      node.nlink--;
      this.releaseNode(node);
    }
  }
private releaseNode(node: MemoryNode): void {
    if (node.nlink !== 0 || node.references !== 0) return;
    const cache = memoryCaches.get(this.ledger)!;
    this.ledger.release(node.type === "symlink" ? node.target.length * 2 : 0, 1);
    if (node.type === "file") {
      if (cache.lastFastFileNode === node) {
        cache.lastFastFilePath = "";
        cache.lastFastFileName = "";
        cache.lastFastFileNode = undefined;
      }
      this.totalBytes -= node.byteLength;
      const alloc = node.allocation;
      node.view = undefined;
      node.sourceRef = undefined;
      node.allocation = DUMMY_POOL_ALLOCATION;
      alloc.release();
      if (this.views === 0) return;
      if (sharedFileNodePoolLen < SHARED_POOL_CAPACITY) {
        sharedFileNodePool[sharedFileNodePoolLen++] = node;
      } else if (cache.files.length < 128) {
        cache.files.push(node);
      }
    } else if (node.type === "symlink") {
      this.symlinkCount--;
    } else {
      if (cache.lastFastDirNode === node) {
        cache.lastFastDirPrefix = "";
        cache.lastFastDirNode = undefined;
      }
      if (node.entries.size === 0) {
        node.entries.clear();
        node.entries.cache = undefined;
        if (this.views === 0) return;
        if (sharedDirectoryNodePoolLen < SHARED_DIR_POOL_CAPACITY) {
          sharedDirectoryNodePool[sharedDirectoryNodePoolLen++] = node;
        } else if (cache.directories.length < 32) {
          cache.directories.push(node);
        }
      }
    }
  }
private permission(node: MemoryNode, mask: number, syscall: string, path: string): void {
    if (((node.mode >> 6) & mask) !== mask) this.fail("EACCES", syscall, path);
  }
private removeLocation(location: Location, path: string, syscall: string, recursive: boolean, now = BigInt(Date.now()) * 1000000n): void {
    const node = location.node!;
    if (this.terminalDot(path)) this.fail("EINVAL", syscall, path);
    if (node === this.root) this.fail("EBUSY", syscall, path);
    this.permission(location.parent, 3, syscall, path);
    if (node.type === "directory" && !recursive) this.fail("EISDIR", syscall, path);
    const cache = memoryCaches.get(this.ledger)!;
    cache.clearWrites();
    const removed = sharedRemovedScratch;
    sharedRemovedLen = 1;
    removed[0] = node;
    sharedRemovedKeyChars = 0;
    sharedRemovedKeyEntries = 0;
    try {
      for (let index = 0; index < sharedRemovedLen; index++) {
        const entry = removed[index]!;
        if (entry.type === "directory" && entry.entries.size > 0) {
          this.permission(entry, 7, syscall, path);
          entry.entries.forEach(collectRemovedChild);
        }
      }
      location.parent.entries.delete(location.name);
      this.ledger.release((location.name.length + sharedRemovedKeyChars) * 2, 1 + sharedRemovedKeyEntries);
      const totalRemoved = sharedRemovedLen;
      for (let i = 0; i < totalRemoved; i++) {
        const entry = removed[i]!;
        removed[i] = DUMMY_POOL_FILE_NODE;
        if (entry.type === "directory") {
          entry.entries.clear();
        }
        entry.nlink--;
        if (entry.nlink !== 0 || entry.references !== 0) {
          entry.ctimeNs = now;
          entry.revision = Math.min(Number.MAX_SAFE_INTEGER + 1, entry.revision + 1);
        }
        this.releaseNode(entry);
      }
    } finally {
      for (let i = 0; i < sharedRemovedLen; i++) removed[i] = DUMMY_POOL_FILE_NODE;
      sharedRemovedLen = 0;
    }
    this.changed(location.parent, now);
  }
private readonly ledger: MemoryLedger;
private readonly directoryLocations = new WeakMap<DirectoryNode, { parent: DirectoryNode; name: string }>();
private mode(mode: number | undefined, fallback: number, syscall: string, path: string): number {
    const value = mode ?? fallback;
    if (!Number.isInteger(value) || value < 0 || value > 0o7777) this.fail("EINVAL", syscall, path);
    return value;
  }
private resizeNode(node: FileNode, length: number, syscall: string, path: string): void {
    this.admitSize(node, length, syscall, path);
    if (length !== node.byteLength) {
      let allocation = node.allocation;
      if (length > node.byteLength) {
        allocation = this.writableAllocation(node, length, syscall, path);
      } else if (allocation.shared || length <= allocation.data.byteLength / 4) {
        // Compact geometrically, leaving room between shrink and growth thresholds.
        allocation = this.allocate(length, syscall, path);
      }
      try {
        if (allocation === node.allocation) allocation.data.fill(0, Math.min(node.byteLength, length), Math.max(node.byteLength, length));
        else allocation.data.set(node.data.subarray(0, length));
      } catch (error) {
        if (allocation !== node.allocation) allocation.release();
        throw error;
      }
      this.replaceData(node, allocation, length);
    }
    this.changed(node);
  }
private addNode<Node extends MemoryNode>(parent: DirectoryNode, name: string, create: () => Node,
    syscall: string, path: string, retainedBytes = 0): Node {
    const bytes = name.length * 2 + retainedBytes;
    this.ledger.reserve(bytes, 2, syscall, path);
    try {
      const node = create();
      if (node.type === "file") this.admitSize(undefined, node.byteLength, syscall, path);
      parent.entries.set(name, node);
      if (node.type === "file") this.totalBytes += node.byteLength;
      else if (node.type === "symlink") this.symlinkCount++;
      this.changed(parent);
      return node;
    } catch (error) {
      this.ledger.release(bytes, 2);
      throw error;
    }
  }
private metadata(mode: number): Metadata {
    const now = BigInt(Date.now()) * 1000000n;
    return {
      mode, ino: this.nextInode++, nlink: 1, references: 0, revision: 0,
      atimeNs: now, mtimeNs: now, ctimeNs: now, birthtimeNs: now,
    };
  }
private nextInode = 1;
private addDirectoryNode(parent: DirectoryNode, name: string, mode: number, syscall: string, path: string, now = BigInt(Date.now()) * 1000000n): DirectoryNode {
    const bytes = name.length * 2;
    this.ledger.reserve(bytes, 2, syscall, path);
    try {
      const node = this.directory(mode, now);
      parent.entries.set(name, node);
      this.changed(parent, now);
      return node;
    } catch (error) {
      this.ledger.release(bytes, 2);
      throw error;
    }
  }
private changed(node: MemoryNode, now = BigInt(Date.now()) * 1000000n): void {
    this._metadataRevision = undefined;
    this.mutationTick = (this.mutationTick + 1) | 0;
    node.revision = node.revision < 1073741823 ? (node.revision + 1) | 0 : Math.min(Number.MAX_SAFE_INTEGER + 1, node.revision + 1);
    node.mtimeNs = node.ctimeNs = now;
  }
private validatePath(path: string, syscall: string): void {
    if (typeof path !== "string" || path.includes("\0")) this.fail("EINVAL", syscall, path);
    if (path.length === 0) this.fail("ENOENT", syscall, path);
    if (this.ledger.limits.maxPathBytes !== Infinity || this.ledger.limits.maxPathComponents !== Infinity) validatePath(path, this.ledger.limits);
  }
private bytes(data: Uint8Array, syscall: string, path: string): MemoryAllocation {
    const allocation = this.allocate(data.byteLength, syscall, path);
    try {
      allocation.data.set(data);
      return allocation;
    } catch (error) {
      allocation.release();
      throw error;
    }
  }
private snapshotBackup(original: FileNode | SymlinkNode, syscall: string, path: string): FileNode | SymlinkNode {
    if (original.type === "file") this.admitSize(undefined, original.byteLength, syscall, path);
    const retainedBytes = original.type === "symlink" ? original.target.length * 2 : 0;
    this.ledger.reserve(retainedBytes, 1, syscall, path);
    let allocation: MemoryAllocation | undefined;
    try {
      const node = original.type === "file"
        ? new MemoryFileNode(original.mode, this.nextInode++, BigInt(Date.now()) * 1000000n, original.byteLength,
          allocation = this.bytes(original.data, syscall, path))
        : { ...this.metadata(original.mode), type: "symlink" as const, target: original.target };
      node.atimeNs = original.atimeNs;
      node.mtimeNs = original.mtimeNs;
      if (node.type === "file") this.totalBytes += node.byteLength;
      else this.symlinkCount++;
      return node;
    } catch (error) {
      allocation?.release();
      this.ledger.release(retainedBytes, 1);
      throw error;
    }
  }
private admitSize(node: FileNode | undefined, length: number, syscall: string, path: string): void {
    this.ledger.fileSize(length, syscall, path);
    const maxBytes = this.ledger.limits.maxBytes;
    if (maxBytes !== undefined && length - (node?.byteLength ?? 0) > maxBytes - this.totalBytes) {
      this.fail("ENOSPC", syscall, path);
    }
  }
private allocate(length: number, syscall: string, path: string, usedLength = length): MemoryAllocation {
    this.ledger.fileSize(length, syscall, path);
    this.ledger.reserve(length, 0, syscall, path);
    if (length === 0) {
      return DUMMY_POOL_ALLOCATION;
    }
    let release: (() => void) | undefined;
    try { release = this.memoryBudget?.reserve(length); }
    catch (error) { this.ledger.release(length, 0); throw error; }
    // Views can outlive files: never recycle their backing buffers across owners.
    try {
      return new MemoryAllocation(new Uint8Array(length), this.ledger, usedLength, false, release);
    } catch (cause) {
      this.ledger.release(length, 0);
      release?.();
      throw new FsError("EFBIG", { syscall, path, cause });
    }
  }
private replaceData(node: FileNode, allocation: MemoryAllocation, length = allocation.data.byteLength): void {
    const previous = node.allocation;
    node.sourceRef = undefined;
    if (length !== node.byteLength && this._cache.census) {
      this._cache.census.total += (BigInt(length) - BigInt(node.byteLength)) * (this._cache.census.counts.get(node) ?? 0n);
    }
    this.totalBytes += length - node.byteLength;
    node.byteLength = length;
    node.view = length === allocation.data.byteLength ? allocation.data : undefined;
    node.allocation = allocation;
    if (previous !== allocation) previous.release();
  }
private totalBytes = 0;
symlinkCount = 0;
private writeAt(node: FileNode, data: Uint8Array, position: number, syscall: string, path: string): void {
    this.writeAtRange(node, data, data.byteLength, position, syscall, path, BigInt(Date.now()) * 1000000n);
  }
readonly _cache: MemoryCache;
private directory(mode: number, now = BigInt(Date.now()) * 1000000n): DirectoryNode {
    const fullMode = typeModes.directory | mode;
    const ino = this.nextInode++;
    let pooled: MemoryDirectoryNode | undefined;
    if (sharedDirectoryNodePoolLen > 0) {
      pooled = sharedDirectoryNodePool[--sharedDirectoryNodePoolLen]!;
      sharedDirectoryNodePool[sharedDirectoryNodePoolLen] = DUMMY_POOL_DIR_NODE;
    } else {
      pooled = memoryCaches.get(this.ledger)?.directories.pop();
    }
    if (pooled) {
      pooled.mode = fullMode;
      pooled.ino = ino;
      pooled.nlink = 1;
      pooled.references = 0;
      pooled.revision = 0;
      pooled.atimeNs = now;
      pooled.mtimeNs = now;
      pooled.ctimeNs = now;
      pooled.birthtimeNs = now;
      pooled.entries.cache = this._cache;
      return pooled;
    }
    const node = new MemoryDirectoryNode(fullMode, ino, now);
    node.entries.cache = this._cache;
    return node;
  }
private fail(code: ErrnoCode, syscall: string, path: string, dest?: string): never {
    throw new FsError(code, { syscall, ...(path ? { path } : {}), ...(dest === undefined ? {} : { dest }) });
  }
private terminalDot(path: string): boolean {
    const len = path.length;
    if (len === 0) return false;
    const last = path.charCodeAt(len - 1);
    if (last !== 46 && last !== 47) return false;
    return /(?:^|\/)\.{1,2}\/*$/.test(path);
  }
mutationTick = 0;
private writableAllocation(node: FileNode, length: number, syscall: string, path: string): MemoryAllocation {
    const curLen = node.byteLength;
    let allocation = node.allocation;
    if (allocation.shared) allocation = this.allocate(length, syscall, path);
    else if (length > allocation.data.byteLength) {
      this.ledger.check(length, 0, syscall, path);
      let capacity: number;
      if (this.ledger.hasInfiniteRetained && this.ledger.hasInfiniteFileBytes && this.ledger.limits.maxBytes === undefined) {
        capacity = curLen === 0 && length >= 8192 && length <= 65536 ? (length <= 16384 ? 16384 : 65536) : Math.max(length, curLen * 2, 64);
      } else {
        const baseCap = curLen === 0 && length >= 8192 && length <= 65536 &&
          this.ledger.limits.maxFileBytes >= 65536 &&
          this.ledger.availableBytes >= 65536 &&
          (this.ledger.limits.maxBytes === undefined || this.ledger.limits.maxBytes - this.totalBytes >= 65536)
          ? 65536
          : Math.max(length, curLen * 2, 64);
        capacity = Math.min(baseCap,
          this.ledger.limits.maxFileBytes, this.ledger.availableBytes);
      }
      allocation = this.allocate(capacity, syscall, path, length);
    }
    // Mark before copying: a failed write can still have touched the destination.
    allocation.usedLength = Math.max(allocation.usedLength, length);
    return allocation;
  }
private writeAtRange(node: FileNode, data: Uint8Array, dataLen: number, position: number, syscall: string, path: string, now: bigint): void {
    if (dataLen === 0) return;
    const end = position + dataLen;
    this.ledger.fileSize(end, syscall, path);
    const curLen = node.byteLength;
    const length = Math.max(curLen, end);
    this.admitSize(node, length, syscall, path);
    const allocation = this.writableAllocation(node, length, syscall, path);
    try {
      const storage = allocation.data;
      if (allocation !== node.allocation && curLen > 0) {
        storage.set((node.view ?? node.allocation.data).subarray(0, curLen));
      }
      if (position > curLen) storage.fill(0, curLen, position);
      const source = data as Uint8Array & { copy(target: Uint8Array, targetStart: number, sourceStart: number, sourceEnd: number): number };
      if (dataLen === data.byteLength) {
        storage.set(data, position);
      } else if (typeof source.copy === "function") {
        source.copy(storage, position, 0, dataLen);
      } else {
        for (let i = 0; i < dataLen; i++) storage[position + i] = data[i]!;
      }
    } catch (error) {
      if (allocation !== node.allocation) allocation.release();
      throw error;
    }
    this.replaceData(node, allocation, length);
    this.changed(node, now);
  }}
