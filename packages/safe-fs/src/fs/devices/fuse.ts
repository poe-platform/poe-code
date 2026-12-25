import { registerFuseIdentity, resolveFuseIdentity, compareFuseInodes } from "../fuse-identity.js";
import { validateSearchCandidates, validateSearchQuery } from "../fuse-search.js";
import { inheritFuseRuntimeIdentity } from "../fuse-runtime-identity.js";
import { fuseAtomicInspections, fuseCommitGuard } from "../fuse-atomic.js";
import { FsError } from "../../contracts/errors.js";
import { composeAbortSignals } from "../../contracts/abort.js";
import { budgetKey } from "../../platform/transport-budget.js";
import type { FuseBatchFile, FuseAppendResult, FuseAttributes, FuseDirectoryEntry, FuseDirectoryHandle, FuseDirectoryPage, ResolvedFusePath, FuseEntry, FuseFileHandle, FuseFileInfo, FuseFileSystem, FuseInode, FuseReadiness, FuseStat, FuseModeRestore, FusePublicationBackup, FuseMutationOptions, FuseReleaseOptions, FuseOpenOptions, FuseGetattrOptions } from "../../contracts/fuse.js";
import type { ExactFileStat } from "../../contracts/object.js";
import { BytePath, fileOffset } from "../../contracts/object.js";
import type { FsOptions } from "../../contracts/filesystem.js";
import { resolveFusePath } from "../fuse-runtime.js";
import { createDeviceYield } from "./stream.js";
const deviceOverlays = new WeakMap<FuseFileSystem, "all" | "null">();
const deviceNames = ["null", "zero", "random", "urandom"] as const;
const deviceMinors = { null: 3n, zero: 5n, random: 8n, urandom: 9n };
const arrayType = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)!.get!;

export interface FuseDescriptorSource {
  readonly identity: object;
  /** Borrowed identity proof. The host keeps this inode live while the source is in use. */
  readonly backing?: { readonly fs: FuseFileSystem; readonly ino: FuseInode };
  getattr(options?: FuseGetattrOptions): Promise<FuseStat>;
  access(mask: number, options?: FsOptions & Pick<FuseOpenOptions, "synchronization">): Promise<void>;
  /** Honor synchronization admission before acquiring the descriptor. */
  open(options?: FuseOpenOptions): Promise<{
    getattr(options?: FuseGetattrOptions): Promise<FuseStat>;
    fileInfo?(options?: FsOptions): Promise<FuseFileInfo>;
    seekEnd?(options?: FsOptions): Promise<bigint>;
    probeRead?(options?: FsOptions): Promise<FuseReadiness>;
    read(offset: bigint, size: number, options?: FsOptions): Promise<Uint8Array>;
    write?(offset: bigint, bytes: Uint8Array, options?: FsOptions): Promise<number>;
    append?(bytes: Uint8Array, options?: FsOptions): Promise<FuseAppendResult>;
    setattr?(changes: FuseAttributes, options?: FsOptions): Promise<FuseStat>;
    flush?(options?: FsOptions): Promise<void>;
    fsync?(dataOnly: boolean, options?: FsOptions): Promise<void>;
    release(options?: FuseReleaseOptions): Promise<void>;
  }>;
}

/** Live entries merged into a directory without changing the backing namespace. */
export interface FuseDirectoryProjection {
  readonly path: string;
  get(name: string): FuseDescriptorSource | undefined;
  names(): Iterable<string>;
}

interface Projection {
  readonly path: string;
  readonly children: Map<string, Projection>;
  files?: FuseDirectoryProjection;
}

/** A supplied revision must change whenever projected names, metadata or access
 * change. Omitting it preserves live behavior without certifying metadata reuse. */
export function createProjectedFuseFileSystem(backing: FuseFileSystem, projections: readonly FuseDirectoryProjection[], metadataRevision?: () => object | undefined): FuseFileSystem {
  const root: Projection = { path: "/", children: new Map() };
  for (const files of projections) {
    if (!files.path.startsWith("/") || files.path === "/" || files.path.endsWith("/")) fail("EINVAL");
    let directory = root;
    for (const name of files.path.slice(1).split("/")) {
      if (!name || name === "." || name === ".." || name.includes("\0")) fail("EINVAL");
      let child = directory.children.get(name);
      if (!child) {
        child = { path: `${directory.path === "/" ? "" : directory.path}/${name}`, children: new Map() };
        directory.children.set(name, child);
      }
      directory = child;
    }
    if (directory.files) fail("EINVAL");
    directory.files = files;
  }
  return createSyntheticFileSystem(backing, [], undefined, root, metadataRevision);
}

type DeviceName = typeof deviceNames[number];
interface Node {
  token: FuseInode;
  kind: "root" | "backing" | "directory" | "descriptors" | "descriptor" | DeviceName;
  source?: FuseDescriptorSource;
  backing?: FuseInode;
  deviceDirectory?: boolean;
  projection?: Projection;
  followParent?: { readonly virtual: FuseInode; readonly directory: ResolvedFusePath };
  references: number;
  backingReferences: number;
  resolved?: ResolvedFusePath[];
  borrowedBoundaries: number;
  entryBoundaries: Set<Node>;
  opens: number;
  pending: Set<Promise<unknown>>;
}
interface Handle {
  node: Node;
  backing?: FuseFileHandle;
  descriptor?: Awaited<ReturnType<FuseDescriptorSource["open"]>>;
  access: FuseOpenOptions["access"];
  yield: ReturnType<typeof createDeviceYield>;
  pending: Set<Promise<void>>;
  closing?: Promise<void>;
}
type DirectoryCursor = { phase: "synthetic"; index: number }
  | { phase: "descriptors"; fd?: number; identity?: object; iterator?: Iterator<number> }
  | { phase: "backing"; offset: bigint; anchor: bigint; distance: bigint; power: bigint };
interface DirectoryPosition { ordinal: bigint; cursor: DirectoryCursor }
interface DirectoryHandle {
  node: Node;
  synthetic?: readonly string[];
  backing?: { ino: FuseInode; dh: FuseDirectoryHandle };
  pending: Set<Promise<unknown>>;
  checkpoints: Map<bigint, DirectoryPosition>;
  last?: DirectoryPosition;
  highWater: bigint;
  queue: Promise<void>;
}
function named(bytes: Uint8Array, name: string): boolean {
  return bytes.length === name.length && bytes.every((byte, index) => byte === name.charCodeAt(index));
}
const projectionDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
function projectionName(bytes: Uint8Array): string | undefined {
  try { return projectionDecoder.decode(bytes); } catch { return undefined; }
}
function virtualStat(node: Node, identityDomain: object): FuseStat {
  const directory = node.kind === "directory" || node.kind === "descriptors";
  return { type: directory ? "directory" : "character", size: 0n, allocatedBytes: 0n,
    ...(node.projection ? {} : { identityDomain, dev: 0n, ino: node.kind === "directory" ? 1n : node.kind === "descriptors" ? 2n : BigInt(deviceNames.indexOf(node.kind as DeviceName) + 3) }),
    mode: directory ? node.projection ? 0o040555 : 0o040755 : 0o020666, uid: 0, gid: 0, nlink: directory ? 2n : 1n,
    atimeNs: 0n, mtimeNs: 0n, ctimeNs: 0n, ...(directory ? {} : {
      rdevMajor: 1n, rdevMinor: deviceMinors[node.kind as DeviceName], preferredIoBlockSize: 4096n,
    }) };
}
function fail(code: "EBADF" | "EINVAL" | "ENOTDIR" | "EISDIR" | "EACCES" | "ENOTSUP" | "ENAMETOOLONG" | "ENOENT" | "EAGAIN" | "ENOSPC" | "EIO"): never {
  throw new FsError(code);
}

/** Overlay virtual devices on native inode operations. A descriptor source
 * overrides the host; undefined hides the endpoint; null borrows the host endpoint
 * through a retained lookup, including its aliases and ownership proof. */
export function createDeviceFuseFileSystem(backing?: FuseFileSystem,
  descriptors?: { get(fd: number): FuseDescriptorSource | null | undefined; keys(): Iterable<number> },
  selection: "all" | "null" = "all"): FuseFileSystem {
  if (backing && !descriptors && deviceOverlays.get(backing) === selection) return backing;
  const visibleDevices: readonly DeviceName[] = selection === "null" ? ["null"] : deviceNames;
  const core = createSyntheticFileSystem(backing, visibleDevices, descriptors);
  if (backing && !descriptors) deviceOverlays.set(core, selection);
  return core;
}

function createSyntheticFileSystem(backing: FuseFileSystem | undefined, visibleDevices: readonly DeviceName[],
  descriptors?: { get(fd: number): FuseDescriptorSource | null | undefined; keys(): Iterable<number> }, projectionRoot?: Projection, projectionRevision?: () => object | undefined): FuseFileSystem {
  const dispatch = <Args extends unknown[], Value>(method: (...args: Args) => Promise<Value>, options: FsOptions, ...args: Args): Promise<Value> => {
    options.signal?.throwIfAborted();
    return Reflect.apply(method, backing, args) as Promise<Value>;
  };
  const nodes = new Map<FuseInode, Node>();
  const byBacking = new Map<FuseInode, Node>();
  const deviceDirectories = new Map<FuseInode, Node>();
  const projectedDirectories = new Map<Projection, Map<FuseInode, Node>>();
  const qualified = new WeakMap<FuseInode, FuseInode>();
  const virtual = new Map<Node["kind"] | object, Node>();
  const handles = new Map<FuseFileHandle, Handle>();
  const directories = new Map<FuseDirectoryHandle, DirectoryHandle>();
  const active = new Set<Promise<void>>();
  const publications = new Set<AbortController>();
  let closed = false;
  let destruction: Promise<void> | undefined;
  let cleanupFailure: { reason: unknown } | undefined;
  const modeRestores = new Set<FuseModeRestore>();
  const ownModeRestore = (backing: FuseModeRestore): FuseModeRestore => {
    let restoring: Promise<void> | undefined;
    const owned: FuseModeRestore = { restore() {
      return restoring ??= Promise.resolve().then(() => backing.restore()).finally(() => { modeRestores.delete(owned); });
    } };
    modeRestores.add(owned);
    return owned;
  };

  const retireAcquired = async (operation: () => Promise<void>, primary: unknown): Promise<void> => {
    try { await operation(); }
    catch (reason) { if (reason !== primary) cleanupFailure ??= { reason }; }
  };
  const invoke = async <Value>(operation: () => Promise<Value>, ino?: FuseInode, fh?: FuseFileHandle): Promise<Value> => {
    if (closed) fail("EBADF");
    let settle!: () => void;
    const marker = new Promise<void>(resolve => { settle = resolve; });
    const node = ino === undefined ? undefined : nodes.get(ino), held = fh === undefined ? undefined : handles.get(fh);
    active.add(marker); node?.pending.add(marker); held?.pending.add(marker);
    try { return await operation(); }
    finally { active.delete(marker); node?.pending.delete(marker); held?.pending.delete(marker); settle(); if (node) retire(node); }
  };
  const allocate = (kind: Node["kind"], ino?: FuseInode, source?: FuseDescriptorSource, followParent?: Node["followParent"], deviceDirectory = false, projection?: Projection): Node => {
    const token = ino === undefined || followParent || deviceDirectory || projection ? {} as FuseInode : qualified.get(ino) ?? {} as FuseInode;
    if (ino !== undefined && !followParent && !deviceDirectory && !projection) qualified.set(ino, token);
    const node: Node = { token, kind, ...(ino === undefined ? {} : { backing: ino }), ...(source === undefined ? {} : { source }), ...(followParent ? { followParent } : {}),
      deviceDirectory, ...(projection ? { projection } : {}), references: 0, backingReferences: 0, borrowedBoundaries: 0, entryBoundaries: new Set(), opens: 0, pending: new Set() };
    nodes.set(node.token, node);
    if (ino !== undefined) {
      if (projection) {
        let entries = projectedDirectories.get(projection);
        if (!entries) { entries = new Map(); projectedDirectories.set(projection, entries); }
        entries.set(ino, node);
      } else if (deviceDirectory) deviceDirectories.set(ino, node);
      else if (!followParent) byBacking.set(ino, node);
    }
    else virtual.set(source?.identity ?? projection ?? kind, node);
    return node;
  };
  const root = backing ? allocate("root",backing.root) : allocate("directory");
  if (projectionRoot) root.projection = projectionRoot;
  const retire = (node: Node): void => {
    if (node === root || node.references || node.borrowedBoundaries || node.opens || node.pending.size) return;
    nodes.delete(node.token);
    if (node.backing !== undefined) { if (byBacking.get(node.backing) === node) byBacking.delete(node.backing); }
    else virtual.delete(node.source?.identity ?? node.projection ?? node.kind);
    if (node.projection && node.backing !== undefined) {
      const entries = projectedDirectories.get(node.projection);
      entries?.delete(node.backing);
      if (!entries?.size) projectedDirectories.delete(node.projection);
    }
    if (node.deviceDirectory) deviceDirectories.delete(node.backing!);
    for (const boundary of node.entryBoundaries) { boundary.borrowedBoundaries--; retire(boundary); }
    node.entryBoundaries.clear();
  };
  const inode = (ino: FuseInode): Node => {
    const node = nodes.get(ino);
    if (!node || node !== root && !node.references && !node.borrowedBoundaries && !node.opens) fail("EBADF");
    return node;
  };
  const handle = (ino: FuseInode, fh: FuseFileHandle): Handle => {
    const held = typeof fh === "object" && fh !== null ? handles.get(fh) : undefined;
    if (!held || held.node.token !== ino || held.closing) fail("EBADF");
    return held;
  };
  const publish = (entry: FuseEntry, followParent?: Node["followParent"], deviceDirectory = false, parent?: Node, projection?: Projection): FuseEntry => {
    const node = projection ? projectedDirectories.get(projection)?.get(entry.ino) ?? allocate("backing", entry.ino, undefined, undefined, false, projection)
      : deviceDirectory ? deviceDirectories.get(entry.ino) ?? allocate("backing", entry.ino, undefined, undefined, true)
      : followParent ? allocate("backing", entry.ino, undefined, followParent) : byBacking.get(entry.ino) ?? allocate("backing", entry.ino);
    node.references++;
    node.backingReferences++;
    let boundary: FuseInode | undefined;
    if (entry.boundary !== undefined) {
      const held = entry.boundary === node.backing ? node
        : (parent?.deviceDirectory || parent?.projection) && entry.boundary === parent.backing ? parent
        : [...parent?.entryBoundaries ?? []].find(boundary => (boundary.deviceDirectory || boundary.projection) && boundary.backing === entry.boundary)
          ?? byBacking.get(entry.boundary) ?? allocate("backing", entry.boundary);
      boundary = held.token;
      if (held !== node && held !== root && !node.entryBoundaries.has(held)) {
        held.borrowedBoundaries++;
        node.entryBoundaries.add(held);
      }
    }
    return { ino: node.token, attr: node.deviceDirectory || node.projection ? {...entry.attr,treeRemoval:false,recursiveRemoval:false} : entry.attr, ...(boundary === undefined ? {} : { boundary }) };
  };
  const virtualEntry = async (node: Node, options: FsOptions): Promise<FuseEntry> => {
    const acquiring = (async () => node === root ? await dispatch(backing!.getattr!, options, backing!.root, undefined, options)
      : node.source ? await node.source.getattr(options) : virtualStat(node, core))();
    node.pending.add(acquiring);
    try {
      const attr = await acquiring;
      options.signal?.throwIfAborted();
      node.references++;
      // Synthetic devices belong to this view's borrowed root domain.
      return { ino: node.token, attr: {...attr,treeRemoval:false,recursiveRemoval:false,...node===root?{}:{conditionalRemoval:false,treeCleanup:false,anonymousFiles:false,atomicPublication:false,preserveIdentityPublication:false}}, boundary: root.token };
    } finally { node.pending.delete(acquiring); retire(node); }
  };
  const descriptorEntry = async (fd: number, options: FsOptions): Promise<FuseEntry> => {
    const source = descriptors!.get(fd);
    options.signal?.throwIfAborted();
    if (source === undefined) fail("ENOENT");
    if (source === null) {
      if (!backing) fail("ENOENT");
      const entry = await resolveFusePath(backing, "/dev/fd/" + fd, options);
      try {
        options.signal?.throwIfAborted();
        const node = byBacking.get(entry.ino) ?? allocate("backing", entry.ino);
        node.references++;
        (node.resolved ??= []).push(entry);
        return { ino: node.token, attr: entry.attr, boundary: root.token };
      } catch (error) { await retireAcquired(entry.forget, error); throw error; }
    }
    return virtualEntry(virtual.get(source.identity) ?? allocate("descriptor", undefined, source), options);
  };
  const directoryOptions = (options: FsOptions = {}): FsOptions => {
    const { signal, pathLimits } = options;
    return { ...(options.removal === undefined ? {} : { removal: options.removal }), [budgetKey]: Reflect.get(options, budgetKey), ...(signal === undefined ? {} : { signal }), ...(pathLimits === undefined ? {} : { pathLimits: { ...pathLimits } }) } as FsOptions;
  };
  const directoryHandle = (ino: FuseInode, dh: FuseDirectoryHandle): DirectoryHandle => {
    const held = directories.get(dh);
    if (!held || held.node.token !== ino) fail("EBADF");
    return held;
  };
  const checkpoint = (held: DirectoryHandle, position: DirectoryPosition): void => {
    let cursor = position.cursor;
    if (cursor.phase === "descriptors") {
      // An iterator advances in place; replay owns a fresh iterator from the fd anchor.
      const { iterator: ignoredIterator, ...saved } = cursor;
      cursor = saved;
    }
    held.checkpoints.delete(position.ordinal);
    held.checkpoints.set(position.ordinal, { ordinal: position.ordinal, cursor });
    if (held.checkpoints.size > 32) held.checkpoints.delete(held.checkpoints.keys().next().value!);
  };
  const syntheticNames = (node: Node): readonly string[] => node.projection ? [...new Set([...node.projection.children.keys(), ...node.projection.files?.names() ?? []])] : node === root && backing ? ["dev"]
    : node.deviceDirectory || node.kind === "directory" ? descriptors ? ["fd", "stdin", "stdout", "stderr"] : visibleDevices : [];
  const shadowed = (node: Node, name: Uint8Array): boolean => {
    if (node.projection) {
      const text = projectionName(name);
      return text !== undefined && (node.projection.children.has(text) || node.projection.files?.get(text) !== undefined);
    }
    if (syntheticNames(node).some(value => named(name, value))) return true;
    if (node.kind !== "descriptors" || !name.length || !name.every(byte => byte >= 48 && byte <= 57)) return false;
    if (name.length > 1 && name[0] === 48) return true;
    let fd = 0;
    for (const byte of name) { fd = fd * 10 + byte - 48; if (!Number.isSafeInteger(fd)) return true; }
    return descriptors!.get(fd) !== null;
  };
  const readBackingPage = async (held: DirectoryHandle, offset: bigint, maximum: number, options: FsOptions): Promise<FuseDirectoryPage> => {
    options.signal?.throwIfAborted();
    const page = await dispatch(backing!.readdir!, options, held.backing!.ino, held.backing!.dh, offset, maximum, options);
    options.signal?.throwIfAborted();
    if (!page || !Array.isArray(page.entries) || typeof page.eof !== "boolean" || page.entries.length > maximum
      || (maximum === 0 ? page.eof : !page.entries.length && !page.eof)) fail("EIO");
    let previous = offset;
    const entries: FuseDirectoryEntry[] = [];
    for (const entry of page.entries) {
      if (entry === null || typeof entry !== "object") fail("EIO");
      const { name: suppliedName, type, nextOffset } = entry;
      if (arrayType.call(suppliedName) !== "Uint8Array") fail("EIO");
      const name = new Uint8Array(suppliedName);
      if (!name.length || name.includes(0) || name.includes(47) || named(name, ".") || named(name, "..")
        || !["file", "directory", "symlink", "character", "fifo", "socket"].includes(type)
        || typeof nextOffset !== "bigint" || nextOffset <= 0n || nextOffset > 0xffffffffffffffffn || nextOffset === previous) fail("EIO");
      entries.push({ name, type, nextOffset });
      previous = nextOffset;
    }
    return { entries, eof: page.eof };
  };
  const readDirectoryPage = async (held: DirectoryHandle, position: DirectoryPosition, maximum: number, options: FsOptions): Promise<{ page: FuseDirectoryPage; position: DirectoryPosition }> => {
    options.signal?.throwIfAborted();
    let { cursor, ordinal } = position;
    // Even a synthetic-only page must consult the currently granted lower handle.
    if (cursor.phase !== "backing" && held.backing) await readBackingPage(held, 0n, 0, options);
    const entries: FuseDirectoryEntry[] = [];
    const emit = (name: Uint8Array, type: ExactFileStat["type"]): void => {
      if (!["file", "directory", "symlink", "character", "fifo", "socket"].includes(type)) fail("EIO");
      if (ordinal === 0xffffffffffffffffn) fail("ENOSPC");
      entries.push({ name: new Uint8Array(name), type, nextOffset: ++ordinal });
    };
    const encode = (name: string) => new TextEncoder().encode(name);
    if (cursor.phase === "synthetic") {
      const names = held.synthetic ?? syntheticNames(held.node);
      for (let index = cursor.index; index < names.length; index++) {
        const name = names[index]!;
        cursor = { phase: "synthetic", index: index + 1 };
        let type: ExactFileStat["type"] = name === "dev" || name === "fd" ? "directory" : "character";
        if (held.node.projection) {
          if (held.node.projection.children.has(name)) type = "directory";
          else {
            const source = held.node.projection.files?.get(name);
            if (!source) continue;
            type = (await source.getattr(options)).type;
            options.signal?.throwIfAborted();
          }
        }
        if (descriptors && (held.node.kind === "directory" || held.node.deviceDirectory) && index > 0) {
          const source = descriptors.get(index - 1);
          options.signal?.throwIfAborted();
          if (source === undefined) continue;
          let attr: ExactFileStat;
          if (source === null) {
            let entry: FuseEntry;
            try { entry = await descriptorEntry(index - 1, options); }
            catch (error) { options.signal?.throwIfAborted(); if (error instanceof FsError && error.code === "ENOENT") continue; throw error; }
            attr = entry.attr; await core.forget(entry.ino, 1);
            options.signal?.throwIfAborted();
            const current = descriptors.get(index - 1);
            options.signal?.throwIfAborted();
            if (current !== null) continue;
          } else {
            try { attr = await source.getattr(options); }
            catch (error) {
              options.signal?.throwIfAborted();
              const current = descriptors.get(index - 1);
              options.signal?.throwIfAborted();
              if (current?.identity !== source.identity) continue;
              throw error;
            }
            options.signal?.throwIfAborted();
            const current = descriptors.get(index - 1);
            options.signal?.throwIfAborted();
            if (current?.identity !== source.identity) continue;
          }
          type = attr.type;
        }
        emit(encode(name), type);
        if (entries.length === maximum) return { page: { entries, eof: index + 1 === names.length && held.backing === undefined }, position: { ordinal, cursor } };
      }
      cursor = { phase: "backing", offset: 0n, anchor: 0n, distance: 0n, power: 1n };
    }
    if (cursor.phase === "descriptors") {
      if (cursor.fd !== undefined) {
        const source = descriptors!.get(cursor.fd);
        options.signal?.throwIfAborted();
        if (source?.identity !== cursor.identity) fail("EAGAIN");
      }
      let iterator = cursor.iterator;
      if (iterator === undefined) {
        const keys = descriptors!.keys();
        options.signal?.throwIfAborted();
        iterator = keys[Symbol.iterator]();
        options.signal?.throwIfAborted();
      }
      if (cursor.iterator === undefined && cursor.fd !== undefined) {
        for (;;) {
          const next = iterator.next();
          options.signal?.throwIfAborted();
          if (next.done) fail("EAGAIN");
          if (!Number.isSafeInteger(next.value) || next.value < 0) fail("EIO");
          if (next.value === cursor.fd) break;
        }
      }
      for (;;) {
        const next = iterator.next();
        options.signal?.throwIfAborted();
        if (next.done) break;
        const fd = next.value;
        if (!Number.isSafeInteger(fd) || fd < 0) fail("EIO");
        const source = descriptors!.get(fd);
        options.signal?.throwIfAborted();
        if (!source) continue;
        let attr: ExactFileStat;
        try { attr = await source.getattr(options); }
        catch (error) {
          options.signal?.throwIfAborted();
          const current = descriptors!.get(fd);
          options.signal?.throwIfAborted();
          if (current?.identity !== source.identity) continue;
          throw error;
        }
        options.signal?.throwIfAborted();
        const current = descriptors!.get(fd);
        options.signal?.throwIfAborted();
        if (current?.identity !== source.identity) continue;
        cursor = { phase: "descriptors", fd, identity: source.identity, iterator };
        emit(encode(String(fd)), attr.type);
        if (entries.length === maximum) return { page: { entries, eof: false }, position: { ordinal, cursor } };
      }
      cursor = { phase: "backing", offset: 0n, anchor: 0n, distance: 0n, power: 1n };
    }
    if (!held.backing) return { page: { entries, eof: true }, position: { ordinal, cursor } };
    while (entries.length < maximum) {
      options.signal?.throwIfAborted();
      const page = await readBackingPage(held, cursor.offset, maximum - entries.length, options);
      for (const { name, type, nextOffset } of page.entries) {
        let anchor: bigint = cursor.anchor, distance: bigint = cursor.distance, power: bigint = cursor.power;
        if (nextOffset === anchor) fail("EIO");
        if (++distance === power) {
          anchor = nextOffset; distance = 0n;
          if (power < 0x10000000000000000n) power *= 2n;
        }
        cursor = { phase: "backing", offset: nextOffset, anchor, distance, power };
        const hidden = shadowed(held.node, name);
        options.signal?.throwIfAborted();
        if (!hidden) emit(name, type);
      }
      // Publish a successful lower page before another read can fail. Continue
      // only when every name was shadowed and the caller has nothing to consume.
      if (page.eof || entries.length) return { page: { entries, eof: page.eof }, position: { ordinal, cursor } };
    }
    return { page: { entries, eof: false }, position: { ordinal, cursor } };
  };
  const directoryPage = async (held: DirectoryHandle, offset: bigint, maximum: number, options: FsOptions): Promise<FuseDirectoryPage> => {
    if (typeof offset !== "bigint" || offset < 0n || offset > 0xffffffffffffffffn || !Number.isSafeInteger(maximum) || maximum < 0) fail("EINVAL");
    if (offset > held.highWater) fail("EINVAL");
    options.signal?.throwIfAborted();
    if (maximum === 0) {
      const saved = offset === 0n ? undefined : held.last?.ordinal === offset ? held.last : held.checkpoints.get(offset);
      const cursor = saved?.cursor;
      if (cursor?.phase === "descriptors" && cursor.fd !== undefined) {
        const source = descriptors!.get(cursor.fd);
        options.signal?.throwIfAborted();
        if (source?.identity !== cursor.identity) fail("EAGAIN");
      }
      // Issued ordinals remain locally valid after checkpoint eviction. A zero
      // lower read validates the retained directory's authority without replay.
      if (held.backing) await readBackingPage(held, cursor?.phase === "backing" ? cursor.offset : 0n, 0, options);
      return { entries: [], eof: false };
    }
    let position: DirectoryPosition = { ordinal: 0n, cursor: held.node.kind === "backing" && !held.node.deviceDirectory && !held.node.projection
      ? { phase: "backing", offset: 0n, anchor: 0n, distance: 0n, power: 1n }
      : held.node.kind === "descriptors" ? { phase: "descriptors" } : { phase: "synthetic", index: 0 } };
    for (const saved of held.checkpoints.values()) if (saved.ordinal <= offset && saved.ordinal > position.ordinal) position = saved;
    if (offset !== 0n && held.last && held.last.ordinal <= offset && held.last.ordinal >= position.ordinal) position = held.last;
    // Cookies are visible ordinals, not snapshots. Mutation may shift the live
    // suffix; replay that no longer reaches an issued ordinal fails EAGAIN.
    while (position.ordinal < offset) {
      const page = await readDirectoryPage(held, position, Number(offset - position.ordinal > 128n ? 128n : offset - position.ordinal), options);
      position = page.position;
      if (page.page.eof && position.ordinal < offset) fail("EAGAIN");
    }
    checkpoint(held, position);
    const result = await readDirectoryPage(held, position, maximum, options);
    held.last = result.position;
    if (held.last.ordinal > held.highWater) held.highWater = held.last.ordinal;
    return result.page;
  };
  const mutationParent = (ino: FuseInode, input: Uint8Array): { node: Node; name: Uint8Array } => {
    const node = inode(ino);
    if (!(input instanceof Uint8Array) || !input.length || input.includes(0) || input.includes(47)
      || named(input, ".") || named(input, "..")) fail("EINVAL");
    const name = new Uint8Array(input);
    if (node.backing === undefined || shadowed(node, name)) throw new FsError("EBUSY");
    return { node, name };
  };
  const mutationOptions = <Options extends FuseMutationOptions>(options: Options): Options => {
    if (options.entries !== undefined) {
      if (!Array.isArray(options.entries)) fail("EINVAL");
      options = {...options, entries: options.entries.map(binding => {
        const parent = inode(binding.parent);
        if (parent.backing === undefined) fail("ENOTSUP");
        if (shadowed(parent, binding.name)) fail("ENOTSUP");
        return {...binding, parent: parent.backing!, name: new Uint8Array(binding.name)};
      })};
    }
    if (options.ancestors === undefined) return options;
    if (!Array.isArray(options.ancestors)) fail("EINVAL");
    return { ...options, ancestors: options.ancestors.map(binding => {
      const parent = inode(binding.parent), child = inode(binding.ino);
      if (parent.backing === undefined || child.backing === undefined) fail("ENOTSUP");
      return { parent: parent.backing, name: new Uint8Array(binding.name), ino: child.backing };
    }) };
  };
  const backupOptions = <Options extends FuseMutationOptions & { readonly backup?: FusePublicationBackup }>(options: Options): Options => {
    const controls = mutationOptions(options), backup = options.backup;
    if (!backup) return controls;
    const { node, name } = mutationParent(backup.parent, backup.name);
    return { ...controls, backup: { ...mutationOptions(backup), parent: node.backing!, name } };
  };
  const operations: Omit<FuseFileSystem, "destroy"> = {
    root: root.token,
    ...(backing?.pathLimits === undefined ? {} : { pathLimits: backing.pathLimits }),
    async lookup(parent, input, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      if (!(input instanceof Uint8Array) || !input.length || input.includes(0) || input.includes(47)) fail("EINVAL");
      const name = new Uint8Array(input);
      if (named(name, ".") || named(name, "..")) fail("EINVAL");
      const node = inode(parent);
      if (node.kind !== "backing" && node.kind !== "root" && node.kind !== "directory" && node.kind !== "descriptors") fail("ENOTDIR");
      if (node.projection) {
        const text = projectionName(name);
        const projection = text === undefined ? undefined : node.projection.children.get(text);
        if (projection) {
          if (node.backing !== undefined) {
            let entry: FuseEntry | undefined;
            try { entry = await dispatch(backing!.lookup, options, node.backing, name, options); }
            catch (error) { if (!(error instanceof FsError) || error.code !== "ENOENT") throw error; }
            if (entry) {
              if (options.signal?.aborted) { await retireAcquired(() => backing!.forget(entry!.ino, 1), options.signal.reason); options.signal.throwIfAborted(); }
              if (entry.attr.type === "directory") return publish(entry, undefined, false, node, projection);
              await backing!.forget(entry.ino, 1);
            }
          }
          return virtualEntry(virtual.get(projection) ?? allocate("directory", undefined, undefined, undefined, false, projection), options);
        }
        const source = text === undefined ? undefined : node.projection.files?.get(text);
        if (source) return virtualEntry(virtual.get(source.identity) ?? allocate("descriptor", undefined, source), options);
      }
      if (!projectionRoot && backing && node === root && named(name, "dev")) {
        await dispatch(backing!.access!, options, backing!.root, 1, options);
        options.signal?.throwIfAborted();
        let entry: FuseEntry | undefined;
        try { entry = await dispatch(backing.lookup, options, backing.root, name, options); }
        catch (error) { if (!(error instanceof FsError) || error.code !== "ENOENT") throw error; }
        if (entry) {
          if (options.signal?.aborted) {
            await retireAcquired(() => backing.forget(entry!.ino, 1), options.signal.reason);
            options.signal.throwIfAborted();
          }
          if (entry.attr.type === "directory") {
            return publish(entry, undefined, true);
          }
          await backing.forget(entry.ino, 1);
        }
        return virtualEntry(virtual.get("directory") ?? allocate("directory"), options);
      }
      if (!node.projection && (node.deviceDirectory || node.kind === "directory" || node.kind === "descriptors")) {
        if (descriptors) {
          if (node.deviceDirectory || node.kind === "directory") {
            if (named(name, "fd")) return virtualEntry(virtual.get("descriptors") ?? allocate("descriptors"), options);
            for (const [fd, alias] of ["stdin", "stdout", "stderr"].entries()) {
              if (named(name, alias)) return descriptorEntry(fd, options);
            }
          } else if (name.every(byte => byte >= 48 && byte <= 57)) {
            let fd = 0;
            for (const byte of name) { fd = fd * 10 + byte - 48; if (!Number.isSafeInteger(fd)) fail("ENOENT"); }
            return descriptorEntry(fd, options);
          }
        } else {
          const device = visibleDevices.find(candidate => named(name, candidate));
          if (device) return virtualEntry(virtual.get(device) ?? allocate(device), options);
        }
      }
      if (node.kind === "directory" || node.kind === "descriptors") {
        // Synthetic directories route ordinary children through retained lower
        // directory identities; they never reopen files by pathname.
        if (!backing) fail("ENOENT");
        let directory: ResolvedFusePath;
        try { directory = await resolveFusePath(backing!, node.projection?.path ?? (node.kind === "descriptors" ? "/dev/fd" : "/dev"), options); }
        catch (error) { if (error instanceof FsError && error.code === "ENOTDIR") fail("ENOENT"); throw error; }
        let entry: FuseEntry | undefined;
        try {
          entry = await dispatch(backing!.lookup!, options, directory.ino, name, options);
          options.signal?.throwIfAborted();
          if (entry.attr.type === "symlink") return publish(entry, { virtual: node.token, directory }, false, node);
          await directory.forget();
          return publish(entry, undefined, false, node);
        } catch (error) {
          if (entry) await retireAcquired(() => backing!.forget(entry!.ino, 1), error);
          await retireAcquired(directory.forget, error);
          if (error instanceof FsError && error.code === "ENOTDIR") fail("ENOENT");
          throw error;
        }
      }
      const entry = await dispatch(backing!.lookup!, options, node.backing!, name, options);
      if (options.signal?.aborted) {
        await retireAcquired(() => backing!.forget(entry.ino, 1), options.signal.reason);
        options.signal.throwIfAborted();
      }
      return publish(entry, undefined, false, node);
    },
    async mkdir(parent, input, mode, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      const { node, name } = mutationParent(parent, input);
      if (!backing!.mkdir) fail("ENOTSUP");
      const acquired = await dispatch(backing!.mkdir!, options, node.backing!, name, mode, mutationOptions(options));
      try {
        const entry = publish(acquired, undefined, false, node);
        return { ...entry, ...(acquired.cleanup ? { cleanup: acquired.cleanup } : {}),
              ...(acquired.modeRestore ? { modeRestore: ownModeRestore(acquired.modeRestore) } : {}) };
      } catch (error) {
            if (acquired.modeRestore) await retireAcquired(() => acquired.modeRestore!.restore(), error);
            if (acquired.cleanup) await retireAcquired(() => acquired.cleanup!.remove(), error);
        await retireAcquired(() => backing!.forget(acquired.ino, 1), error);
        throw error;
      }
    },
    async symlink(parent, input, target, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      const { node, name } = mutationParent(parent, input);
      if (!backing!.symlink) fail("ENOTSUP");
      const acquired = await dispatch(backing!.symlink!, options, node.backing!, name, target, mutationOptions(options));
      try {
        const entry = publish(acquired, undefined, false, node);
        return entry;
      } catch (error) {
        await retireAcquired(() => backing!.forget(acquired.ino, 1), error);
        throw error;
      }
    },
    async publish(parent, input, source, options) {
      options = { ...options };
      options.signal?.throwIfAborted();
      const { node, name } = mutationParent(parent, input);
      if (!backing!.publish) fail("ENOTSUP");
      for (const binding of options.remove ?? []) mutationParent(binding.parent, binding.name);
      const controls = {...backupOptions(options), ...(options.remove === undefined ? {} : {
        remove: mutationOptions({entries: options.remove}).entries!,
      })};
      const acquired = await dispatch(backing!.publish!, options, node.backing!, name, source, controls);
      try {
        const entry = publish(acquired, undefined, false, node);
        return acquired.cleanup ? { ...entry, cleanup: acquired.cleanup } : entry;
      } catch (error) {
            if (acquired.cleanup) await retireAcquired(() => acquired.cleanup!.remove(), error);
        await retireAcquired(() => backing!.forget(acquired.ino, 1), error);
        throw error;
      }
    },
    async publishSymlink(parent, input, target, options) {
      options = { ...options };
      options.signal?.throwIfAborted();
      const { node, name } = mutationParent(parent, input);
      if (!backing!.publishSymlink) fail("ENOTSUP");
      const acquired = await dispatch(backing!.publishSymlink!, options, node.backing!, name, target, backupOptions(options));
      try { return publish(acquired, undefined, false, node); }
      catch (error) { await retireAcquired(() => backing!.forget(acquired.ino, 1), error); throw error; }
    },
    async createAnonymous(parent, mode, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      const node = inode(parent);
      if (node.backing === undefined) fail("EACCES");
      if (!backing!.createAnonymous) fail("ENOTSUP");
      const acquired = await dispatch(backing!.createAnonymous!, options, node.backing!, mode, options);
      try {
        const entry = publish(acquired, undefined, false, node);
        const fh = {} as FuseFileHandle, created = inode(entry.ino);
        handles.set(fh, { node: created, backing: acquired.fh, access: "readwrite", yield: createDeviceYield(), pending: new Set() });
        created.opens++;
        return { ...entry, fh, creation: acquired.creation, ...(acquired.cleanup ? {cleanup: acquired.cleanup} : {}) };
      } catch (error) {
        if (acquired.cleanup) await retireAcquired(() => acquired.cleanup!.remove(), error);
        await retireAcquired(() => backing!.release(acquired.ino, acquired.fh, { discard: true }), error);
        await retireAcquired(() => backing!.forget(acquired.ino, 1), error);
        throw error;
      }
    },
    async create(parent, input, options) {
      if (options.writeOperation !== undefined && options.writeOperation !== "write" && options.writeOperation !== "append") fail("EINVAL");
      if (options.synchronization !== undefined && options.synchronization !== "data" && options.synchronization !== "all") fail("EINVAL");
      options = { ...options };
      options.signal?.throwIfAborted();
      const parentNode = inode(parent);
      if (descriptors && (parentNode.kind === "descriptors" && input.length > 0 && input.every(byte => byte >= 48 && byte <= 57)
        || (parentNode.kind === "directory" || parentNode.deviceDirectory) && ["stdin", "stdout", "stderr"].some(name => named(input, name)))) fail("ENOENT");
      const { node, name } = mutationParent(parent, input);
      if (options.synchronization !== undefined && !backing!.fsync) fail("ENOTSUP");
      if (!backing!.create || options.writeOperation !== undefined && !backing![options.writeOperation]) fail("ENOTSUP");
      const acquired = await dispatch(backing!.create!, options, node.backing!, name, mutationOptions(options));
      try {
        const entry = publish(acquired, undefined, false, node);
        const fh = {} as FuseFileHandle, created = inode(entry.ino);
        handles.set(fh, { node: created, backing: acquired.fh, access: options.access ?? "write", yield: createDeviceYield(), pending: new Set() });
        created.opens++;
        return { ...entry, fh, creation: acquired.creation, ...(acquired.cleanup ? {cleanup: acquired.cleanup} : {}) };
      } catch (error) {
        if (acquired.cleanup) await retireAcquired(() => acquired.cleanup!.remove(), error);
        await retireAcquired(() => backing!.release(acquired.ino, acquired.fh, { discard: true }), error);
        await retireAcquired(() => backing!.forget(acquired.ino, 1), error);
        throw error;
      }
    },
    async unlink(parent, input, options = {}) {
      options.signal?.throwIfAborted();
      const { node, name } = mutationParent(parent, input);
      if (!backing!.unlink) fail("ENOTSUP");
      return dispatch(backing!.unlink!, options, node.backing!, name, mutationOptions(options));
    },
    async rmdir(parent, input, options = {}) {
      options.signal?.throwIfAborted();
      const directory = inode(parent);
      if ((directory.kind === "directory" || directory.deviceDirectory) && !descriptors && input instanceof Uint8Array && visibleDevices.some(name => named(input, name))) fail("ENOTDIR");
      const { node, name } = mutationParent(parent, input);
      if (!backing!.rmdir) fail("ENOTSUP");
      return dispatch(backing!.rmdir!, options, node.backing!, name, mutationOptions(options));
    },
    async trashPut(parent, input, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      const { node, name } = mutationParent(parent, input);
      if (!backing!.trashPut) fail("ENOTSUP");
      await dispatch(backing!.trashPut!, options, node.backing!, name, options);
    },
    async trashList(directory, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      const node = inode(directory);
      if (node.backing === undefined || !backing!.trashList) fail("ENOTSUP");
      return dispatch(backing!.trashList!, options, node.backing, options);
    },
    async trashRestore(directory, item, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      const node = inode(directory);
      if (node.backing === undefined || node.deviceDirectory || node.projection) throw new FsError("EBUSY");
      if (!backing!.trashRestore) fail("ENOTSUP");
      await dispatch(backing!.trashRestore!, options, node.backing, item, options);
    },
    async checkEntries(options) {
      options.signal?.throwIfAborted();
      if (!backing!.checkEntries) fail("ENOTSUP");
      await dispatch(backing!.checkEntries!, options, mutationOptions(options));
    },
    async checkTreeCleanup(cleanup, ino, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      const node = inode(ino);
      if (node.backing === undefined || !backing!.checkTreeCleanup) fail("ENOTSUP");
      await dispatch(backing!.checkTreeCleanup!, options, cleanup, node.backing, options);
    },
    async prepareTreeCleanup(parent, input, ino, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      const { node, name } = mutationParent(parent, input), child = inode(ino);
      if (child.backing === undefined || !backing!.prepareTreeCleanup) fail("ENOTSUP");
      return invoke(async () => {
        const cleanup = await dispatch(backing!.prepareTreeCleanup!, options, node.backing!, name, child.backing!, mutationOptions(options));
        try { options.signal?.throwIfAborted(); return cleanup; }
        catch (error) { await retireAcquired(() => cleanup.remove(), error); throw error; }
      }, ino);
    },
    async removeTree(parent, input, options) {
      options = { ...options };
      options.signal?.throwIfAborted();
      const { node, name } = mutationParent(parent, input);
      if (!backing!.removeTree) fail("ENOTSUP");
      await dispatch(backing!.removeTree!, options, node.backing!, name, mutationOptions(options));
    },
    async removeRecursive(parent, input, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      const { node, name } = mutationParent(parent, input);
      if (!backing!.removeRecursive) fail("ENOTSUP");
      await dispatch(backing!.removeRecursive, options, node.backing!, name, mutationOptions(options));
    },
    async rename(parent, input, destination, newInput, options = {}) {
      const source = mutationParent(parent, input), target = mutationParent(destination, newInput);
      options.signal?.throwIfAborted();
      if (!backing!.rename) fail("ENOTSUP");
      await invoke(() => dispatch(backing!.rename!, options, source.node.backing!, source.name, target.node.backing!, target.name, mutationOptions(options)), destination);
    },
    async checkLink(sourceParent, sourceName, targetParent, targetName, options = {}) {
      options.signal?.throwIfAborted();
      const source = mutationParent(sourceParent, sourceName), target = mutationParent(targetParent, targetName);
      if (!backing?.checkLink) fail("ENOTSUP");
      return invoke(() => dispatch(backing!.checkLink!, options, source.node.backing!, source.name,
        target.node.backing!, target.name, options), targetParent);
    },
    async link(ino, parent, input, options = {}) {
      const source = inode(ino), { node, name } = mutationParent(parent, input);
      options.signal?.throwIfAborted();
      if (source === root || source.deviceDirectory || source.projection || source.backing === undefined) throw new FsError("EPERM");
      if (!backing!.link) fail("ENOTSUP");
      return invoke(async () => {
        const entry = await dispatch(backing!.link!, options, source.backing!, node.backing!, name, backupOptions(options));
        try { return publish(entry, undefined, false, node); }
        catch (error) { await retireAcquired(() => backing!.forget(entry.ino, 1), error); throw error; }
      }, parent);
    },
    async forget(ino, count) {
      const node = inode(ino);
      if (!Number.isSafeInteger(count) || count < 0 || count > node.references) fail("EINVAL");
      if (!count) return;
      const forwarded = Math.min(count, node.backingReferences);
      node.references -= count;
      node.backingReferences -= forwarded;
      const delegated = count - forwarded;
      const resolved = node.resolved?.splice(-delegated, delegated) ?? [];
      const admitted = node.references || node.opens || node === root ? [] : [...node.pending];
      const pending = Promise.resolve().then(async () => {
        await Promise.allSettled(admitted);
        const directory = node.references ? undefined : node.followParent?.directory;
        if (directory) delete node.followParent;
        const released = await Promise.allSettled([
          ...(forwarded ? [backing!.forget(node.backing!, forwarded)] : []),
          ...(directory ? [directory.forget()] : []),
          ...resolved.map(entry => entry.forget()),
        ]);
        const failure = released.find(result => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
      });
      // Retain bookkeeping while the release crosses an asynchronous backend.
      const marker = pending.then(() => {}, () => {});
      node.pending.add(marker);
      try { await pending; }
      finally {
        node.pending.delete(marker);
        retire(node);
      }
    },
    async getxattr(ino, name, options = {}) {
      const node = inode(ino);
      if (node.backing === undefined || !backing?.getxattr) fail("ENOTSUP");
      return dispatch(backing.getxattr, options, node.backing, name, options);
    },
    async listxattr(ino, options = {}) {
      const node = inode(ino);
      if (node.backing === undefined || !backing?.listxattr) fail("ENOTSUP");
      return dispatch(backing.listxattr, options, node.backing, options);
    },
    async setIoFlags(ino, fh, flags, options = {}) {
      const held = handle(ino, fh);
      if (held.backing === undefined || !backing?.setIoFlags) fail("ENOTSUP");
      return dispatch(backing.setIoFlags, options, held.node.backing!, held.backing, flags, options);
    },
    async getlk(ino, fh, owner, lock, options = {}) {
      const held = handle(ino, fh);
      if (held.backing === undefined || !backing?.getlk || !backing.setlk || !backing.releaseLocks) fail("ENOTSUP");
      return dispatch(backing.getlk, options, held.node.backing!, held.backing, owner, lock, options);
    },
    async setlk(ino, fh, owner, lock, options = {}) {
      const held = handle(ino, fh);
      if (held.backing === undefined || !backing?.getlk || !backing.setlk || !backing.releaseLocks) fail("ENOTSUP");
      return dispatch(backing.setlk, options, held.node.backing!, held.backing, owner, lock, options);
    },
    async releaseLocks(ino, fh, owner) {
      const held = handle(ino, fh);
      if (held.backing !== undefined) await backing?.releaseLocks?.(held.node.backing!, held.backing, owner);
    },
    async ioctl(ino, fh, operation, input, options = {}) {
      const held = handle(ino, fh);
      if (held.backing === undefined || !backing?.ioctl) fail("ENOTSUP");
      return dispatch(backing.ioctl, options, held.node.backing!, held.backing, operation, input, options);
    },
    async getpath(ino, options = {}) {
      options.signal?.throwIfAborted();
      const node = inode(ino);
      if (node.backing !== undefined) {
        if (!backing!.getpath) fail("ENOTSUP");
        return dispatch(backing!.getpath!, options, node.backing, options);
      }
      if (node.kind !== "directory" && node.kind !== "descriptors") fail("ENOTDIR");
      return new BytePath(new TextEncoder().encode(node.projection?.path ?? (node.kind === "directory" ? backing ? "/dev" : "/" : backing ? "/dev/fd" : "/fd")));
    },
    async getattr(ino, fh, options = {}) {
      options.signal?.throwIfAborted();
      const held = fh === undefined ? undefined : handle(ino, fh);
      const node = held?.node ?? inode(ino);
      if (node.backing === undefined && !node.source && options.expected !== undefined) fail("ENOTSUP");
      const attr = node.backing !== undefined ? await dispatch(backing!.getattr!, options, node.backing, held?.backing, options)
        : held?.descriptor ? await held.descriptor.getattr(options)
        : node.source ? await node.source.getattr(options) : virtualStat(node, core);
      return node.kind === "backing" ? node.deviceDirectory || node.projection ? {...attr,treeRemoval:false,recursiveRemoval:false} : attr : {...attr,treeRemoval:false,recursiveRemoval:false,...node===root?{}:{conditionalRemoval:false,treeCleanup:false,anonymousFiles:false,atomicPublication:false,preserveIdentityPublication:false}};
    },
    async access(ino, mask, options = {}) {
      if (options.synchronization !== undefined && options.synchronization !== "data" && options.synchronization !== "all") fail("EINVAL");
      options.signal?.throwIfAborted();
      if (!Number.isInteger(mask) || mask < 0 || mask > 7) fail("EINVAL");
      const node = inode(ino);
      if (options.synchronization !== undefined && node.backing !== undefined && !backing!.fsync) fail("ENOTSUP");
      if (node.backing !== undefined) return dispatch(backing!.access!, options, node.backing, mask, options);
      if (node.source) return node.source.access(mask, options);
      if (options.synchronization !== undefined) fail("ENOTSUP");
      if (node.kind === "directory" || node.kind === "descriptors" ? mask & 2 : mask & 1) fail("EACCES");
    },
    async openReadRange(ino, start, endExclusive, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      const node = inode(ino);
      if (node.backing === undefined || !backing!.openReadRange) fail("ENOTSUP");
      let acquired: FuseFileHandle | undefined;
      const opening = Promise.resolve().then(async () => {
        acquired = await dispatch(backing!.openReadRange!, options, node.backing!, start, endExclusive, options);
        options.signal?.throwIfAborted();
      });
      node.pending.add(opening);
      try {
        await opening;
        const fh = {} as FuseFileHandle;
        handles.set(fh, { node, backing: acquired!, access: "read", yield: createDeviceYield(), pending: new Set() });
        node.opens++;
        return fh;
      } catch (error) {
        if (acquired !== undefined) await retireAcquired(() => backing!.release(node.backing!, acquired!, { discard: true }), error);
        throw error;
      } finally { node.pending.delete(opening); retire(node); }
    },
    async statChild(parent, input, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      if (!(input instanceof Uint8Array) || !input.length || input.includes(0) || input.includes(47)
        || named(input, ".") || named(input, "..")) fail("EINVAL");
      const name = new Uint8Array(input), node = inode(parent);
      if (node.backing === undefined || shadowed(node, name) || !backing!.statChild) fail("ENOTSUP");
      return dispatch(backing!.statChild!, options, node.backing, name, options);
    },
    async statChildren(parent, inputs, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      if (inputs.some(input => !(input instanceof Uint8Array) || !input.length || input.includes(0) || input.includes(47)
        || named(input, ".") || named(input, ".."))) fail("EINVAL");
      const names = inputs.map(input => new Uint8Array(input)), node = inode(parent);
      if (node.backing === undefined || !backing!.statChildren) fail("ENOTSUP");
      // Device names shadow backing children; their callers stat them by path.
      const hidden = names.map(name => shadowed(node, name));
      const backed = names.filter((_, index) => !hidden[index]);
      const stats = backed.length ? await dispatch(backing!.statChildren!, options, node.backing, backed, options) : [];
      if (stats.length !== backed.length) fail("EIO");
      let index = 0;
      return names.map((_, position) => hidden[position] ? new FsError("ENOTSUP") : stats[index++]!);
    },
    async scanTree(ino, maxEntries, maxDepth, options = {}) {
      options.signal?.throwIfAborted();
      const node = inode(ino);
      if (node.backing === undefined || syntheticNames(node).length || !backing!.scanTree) fail("ENOTSUP");
      return dispatch(backing!.scanTree, options, node.backing, maxEntries, maxDepth, options);
    },
    async searchCandidates(ino, query, options = {}) {
      query = { ...query }; options = { ...options };
      options.signal?.throwIfAborted();
      const node = inode(ino);
      validateSearchQuery(query);
      if (node.backing === undefined || syntheticNames(node).length || !backing!.searchCandidates) fail("ENOTSUP");
      const result = await dispatch(backing!.searchCandidates, options, node.backing, query, options);
      validateSearchCandidates(result, query.limit, options);
      return result;
    },
    async readdirChild(parent, input, maxEntries, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      if (input !== undefined && (!(input instanceof Uint8Array) || !input.length || input.includes(0) || input.includes(47)
        || named(input, ".") || named(input, ".."))) fail("EINVAL");
      const name = input === undefined ? undefined : new Uint8Array(input), node = inode(parent);
      if (node.backing === undefined || (name === undefined ? syntheticNames(node).length > 0 : shadowed(node, name)) || !backing!.readdirChild) fail("ENOTSUP");
      return dispatch(backing!.readdirChild!, options, node.backing, name, maxEntries, options);
    },
    async writeChild(parent, input, bytes, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      if (Reflect.get(options, "ancestors") !== undefined || Reflect.get(options, "entries") !== undefined) fail("ENOTSUP");
      if (!(input instanceof Uint8Array) || !input.length || input.includes(0) || input.includes(47)
        || named(input, ".") || named(input, "..")) fail("EINVAL");
      const name = new Uint8Array(input), node = inode(parent);
      if (node.backing === undefined || shadowed(node, name) || !backing!.writeChild) fail("ENOTSUP");
      return dispatch(backing!.writeChild!, options, node.backing, name, bytes, options);
    },
    async readChild(parent, input, maxBytes, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      if (!(input instanceof Uint8Array) || !input.length || input.includes(0) || input.includes(47)
        || named(input, ".") || named(input, "..")) fail("EINVAL");
      const name = new Uint8Array(input), node = inode(parent);
      if (node.backing === undefined || shadowed(node, name) || !backing!.readChild) fail("ENOTSUP");
      return dispatch(backing!.readChild!, options, node.backing, name, maxBytes, options);
    },
    async readAll(ino, maxBytes, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      const node = inode(ino);
      if (node.backing === undefined || !backing!.readAll) fail("ENOTSUP");
      return dispatch(backing!.readAll!, options, node.backing, maxBytes, options);
    },
    async openSnapshot(ino, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      const node = inode(ino);
      if (node.backing === undefined || !backing!.openSnapshot) fail("ENOTSUP");
      let acquired: FuseFileHandle | undefined;
      const opening = Promise.resolve().then(async () => {
        acquired = await dispatch(backing!.openSnapshot!, options, node.backing!, options);
        options.signal?.throwIfAborted();
      });
      node.pending.add(opening);
      try {
        await opening;
        const fh = {} as FuseFileHandle;
        handles.set(fh, { node, backing: acquired!, access: "read", yield: createDeviceYield(), pending: new Set() });
        node.opens++;
        return fh;
      } catch (error) {
        if (acquired !== undefined) await retireAcquired(() => backing!.release(node.backing!, acquired!, { discard: true }), error);
        throw error;
      } finally { node.pending.delete(opening); retire(node); }
    },
    async open(ino, options = {}) {
      if (options.writeOperation !== undefined && options.writeOperation !== "write" && options.writeOperation !== "append") fail("EINVAL");
      if (options.synchronization !== undefined && options.synchronization !== "data" && options.synchronization !== "all") fail("EINVAL");
      options = { ...options };
      options.signal?.throwIfAborted();
      const node = inode(ino);
      const access = options.access ?? "read";
      if (!["read", "write", "readwrite"].includes(access)) fail("EINVAL");
      if (node.backing === undefined && (options.ancestors?.length || options.entries?.length || Reflect.get(options, fuseCommitGuard))) fail("ENOTSUP");
      let acquired: FuseFileHandle | undefined;
      let descriptor: Awaited<ReturnType<FuseDescriptorSource["open"]>> | undefined;
      const opening = Promise.resolve().then(async () => {
        if (node.backing !== undefined) {
          if (options.synchronization !== undefined && !backing!.fsync) fail("ENOTSUP");
          if (options.writeOperation !== undefined && !backing![options.writeOperation]) fail("ENOTSUP");
          acquired = await dispatch(backing!.open!, options, node.backing, mutationOptions(options));
        }
        else if (node.source) descriptor = await node.source.open(options);
        else {
          if (node.kind === "directory" || node.kind === "descriptors") fail("EISDIR");
          if (options.synchronization !== undefined || options.special !== "character") fail("ENOTSUP");
        }
        options.signal?.throwIfAborted();
      });
      node.pending.add(opening);
      try {
        await opening;
        const fh = {} as FuseFileHandle;
        handles.set(fh, { node, ...(acquired === undefined ? {} : { backing: acquired }),
          ...(descriptor === undefined ? {} : { descriptor }), access, yield: createDeviceYield(), pending: new Set() });
        node.opens++;
        return fh;
      } catch (error) {
        if (acquired !== undefined) await retireAcquired(() => backing!.release(node.backing!, acquired!, { discard: true }), error);
        if (descriptor) await retireAcquired(() => descriptor!.release({ discard: true }), error);
        throw error;
      } finally { node.pending.delete(opening); retire(node); }
    },
    async fileInfo(ino, fh, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      const held = handle(ino, fh);
      let info: FuseFileInfo;
      if (held.backing !== undefined) {
        if (!backing!.fileInfo) fail("ENOTSUP");
        info = await dispatch(backing!.fileInfo!, options, held.node.backing!, held.backing, options);
      } else if (held.descriptor) {
        if (!held.descriptor.fileInfo) fail("ENOTSUP");
        info = await held.descriptor.fileInfo(options);
      } else info = { seekable: true, appendPosition: false };
      options.signal?.throwIfAborted();
      const seekable = info?.seekable;
      const appendPosition = info?.appendPosition;
      const wholeFile = info?.wholeFile;
      const publication = info?.publication;
      if (typeof seekable !== "boolean" || appendPosition !== undefined && typeof appendPosition !== "boolean"
        || wholeFile !== undefined && typeof wholeFile !== "boolean"
        || publication !== undefined && publication !== "conditional" && publication !== "staged") fail("EIO");
      return { seekable, ...(wholeFile === undefined ? {} : { wholeFile }), ...(appendPosition === undefined ? {} : { appendPosition }),
        ...(publication === undefined ? {} : { publication }) };
    },
    async seekEnd(ino, fh, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      const held = handle(ino, fh);
      let position: bigint;
      if (held.backing !== undefined) {
        if (!backing!.seekEnd) fail("ENOTSUP");
        position = await dispatch(backing!.seekEnd!, options, held.node.backing!, held.backing, options);
      } else if (held.descriptor) {
        if (!held.descriptor.seekEnd) fail("ENOTSUP");
        position = await held.descriptor.seekEnd(options);
      } else position = 0n;
      options.signal?.throwIfAborted();
      if (typeof position !== "bigint" || position < 0n || position > 0x7fffffffffffffffn) fail("EIO");
      return position;
    },
    async probeRead(ino, fh, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      const held = handle(ino, fh);
      const readiness = held.backing !== undefined
        ? backing!.probeRead ? await dispatch(backing!.probeRead!, options, held.node.backing!, held.backing, options) : fail("ENOTSUP")
        : held.descriptor ? held.descriptor.probeRead ? await held.descriptor.probeRead(options) : fail("ENOTSUP") : "ready";
      options.signal?.throwIfAborted();
      if (readiness !== "ready" && readiness !== "blocked" && readiness !== "unknown") fail("EIO");
      return readiness;
    },
    async read(ino, fh, offset, size, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      const held = handle(ino, fh);
      if (held.access === "write") fail("EBADF");
      if (typeof offset !== "bigint" || !Number.isSafeInteger(size) || size < 0) fail("EINVAL");
      fileOffset(offset);
      if (held.backing !== undefined) return dispatch(backing!.read!, options, held.node.backing!, held.backing, offset, size, options);
      if (held.descriptor) return held.descriptor.read(offset, size, options);
      if (held.node.kind === "null" || size === 0) return new Uint8Array();
      if (held.node.kind !== "zero" && typeof globalThis.crypto?.getRandomValues !== "function") fail("ENOTSUP");
      try {
        const bytes = new Uint8Array(Math.min(size, 65536));
        await held.yield(bytes.length, options.signal);
        handle(ino, fh);
        options.signal?.throwIfAborted();
        if (held.node.kind !== "zero") globalThis.crypto.getRandomValues(bytes);
        return bytes;
      } catch (cause) {
        options.signal?.throwIfAborted();
        throw new FsError("EIO", {cause});
      }
    },
    async write(ino, fh, offset, bytes, options = {}) {
      options.signal?.throwIfAborted();
      const held = handle(ino, fh);
      if (held.access === "read") fail("EBADF");
      if (!(bytes instanceof Uint8Array)) fail("EINVAL");
      if (typeof offset !== "bigint") fail("EINVAL");
      fileOffset(offset);
      if (held.backing !== undefined) {
        if (!backing!.write) fail("ENOTSUP");
        return dispatch(backing!.write!, options, held.node.backing!, held.backing, offset, bytes, mutationOptions(options));
      }
      if (options.ancestors?.length || options.entries?.length || Reflect.get(options, fuseCommitGuard)) fail("ENOTSUP");
      if (held.descriptor) {
        if (!held.descriptor.write) fail("ENOTSUP");
        return held.descriptor.write(offset, bytes, options);
      }
      if (held.node.kind === "urandom") throw new FsError("EPERM");
      await held.yield(bytes.length, options.signal);
      handle(ino, fh);
      options.signal?.throwIfAborted();
      return bytes.length;
    },
    async append(ino, fh, bytes, options = {}) {
      options.signal?.throwIfAborted();
      const held = handle(ino, fh);
      if (held.access === "read") fail("EBADF");
      if (!(bytes instanceof Uint8Array)) fail("EINVAL");
      if (held.backing !== undefined) {
        if (!backing!.append) fail("ENOTSUP");
        return dispatch(backing!.append!, options, held.node.backing!, held.backing, bytes, mutationOptions(options));
      }
      if (options.ancestors?.length || options.entries?.length || Reflect.get(options, fuseCommitGuard)) fail("ENOTSUP");
      if (held.descriptor) {
        if (!held.descriptor.append) fail("ENOTSUP");
        return held.descriptor.append(bytes, options);
      }
      if (held.node.kind === "urandom") throw new FsError("EPERM");
      await held.yield(bytes.length, options.signal);
      handle(ino, fh);
      options.signal?.throwIfAborted();
      return { count: bytes.length };
    },
    async setattr(ino, changes, fh, options = {}) {
      options.signal?.throwIfAborted();
      const held = fh === undefined ? undefined : handle(ino, fh), node = held?.node ?? inode(ino);
      if (node === root || node.deviceDirectory || node.projection) throw new FsError("EBUSY");
      if (held?.descriptor) {
        if (held.access === "read") fail("EBADF");
        if (!held.descriptor.setattr) fail("ENOTSUP");
        return held.descriptor.setattr(changes, options);
      }
      if (changes.size !== undefined && deviceNames.some(name => node.kind === name)) {
        if (held?.access === "read") fail("EBADF");
        fail("EINVAL");
      }
      if (node.backing === undefined || !backing!.setattr) fail("ENOTSUP");
      return dispatch(backing!.setattr!, options, node.backing, changes, held?.backing, mutationOptions(options));
    },
    async flush(ino, fh, options = {}) {
      options.signal?.throwIfAborted();
      const held = handle(ino, fh);
      if (held.backing !== undefined) {
        if (!backing!.flush) fail("ENOTSUP");
        return dispatch(backing!.flush!, options, held.node.backing!, held.backing, options);
      }
      await held.descriptor?.flush?.(options);
    },
    async fsync(ino, fh, dataOnly, options = {}) {
      options.signal?.throwIfAborted();
      const held = handle(ino, fh);
      if (typeof dataOnly !== "boolean") fail("EINVAL");
      if (held.backing !== undefined) {
        if (!backing!.fsync) fail("ENOTSUP");
        return dispatch(backing!.fsync!, options, held.node.backing!, held.backing, dataOnly, options);
      }
      if (held.descriptor) {
        if (!held.descriptor.fsync) fail("ENOTSUP");
        await held.descriptor.fsync(dataOnly, options);
      } else fail("ENOTSUP");
    },
    async release(ino, fh, options) {
      const held = typeof fh === "object" && fh !== null ? handles.get(fh) : undefined;
      if (!held || held.node.token !== ino) fail("EBADF");
      handles.delete(fh);
      return held.closing = (async () => {
        try {
          await Promise.allSettled([...held.pending]);
          if (held.backing !== undefined) await backing!.release(held.node.backing!, held.backing, options);
          if (held.descriptor) await held.descriptor.release(options);
        }
        finally { held.node.opens--; retire(held.node); }
      })();
    },
    async opendir(ino, supplied) {
      const options = directoryOptions(supplied);
      options.signal?.throwIfAborted();
      const node = inode(ino);
      if (!["root", "backing", "directory", "descriptors"].includes(node.kind)) fail("ENOTDIR");
      let retained: ResolvedFusePath | undefined;
      let acquired: DirectoryHandle["backing"];
      const opening = Promise.resolve().then(async () => {
        let target = node.backing;
        if (target === undefined && backing) {
          try { retained = await resolveFusePath(backing!, node.projection?.path ?? (node.kind === "descriptors" ? "/dev/fd" : "/dev"), options); target = retained.ino; }
          catch (error) { if (!(error instanceof FsError) || error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error; }
        }
        if (target !== undefined) {
          try { acquired = { ino: target, dh: await dispatch(backing!.opendir!, options, target, options) }; }
          catch (error) { if (node.backing !== undefined || !(error instanceof FsError) || error.code !== "ENOTDIR") throw error; }
        }
        if (retained) { const owned = retained; retained = undefined; await owned.forget(); }
        options.signal?.throwIfAborted();
        if (closed) fail("EBADF");
      });
      node.pending.add(opening);
      try {
        await opening;
        const dh = {} as FuseDirectoryHandle;
        directories.set(dh, { node, ...(node.projection ? { synthetic: syntheticNames(node) } : {}), ...(acquired === undefined ? {} : { backing: acquired }), pending: new Set(), checkpoints: new Map(), highWater: 0n, queue: Promise.resolve() });
        node.opens++;
        return dh;
      } catch (error) {
        if (acquired) await retireAcquired(() => backing!.releasedir(acquired!.ino, acquired!.dh), error);
        if (retained) await retireAcquired(retained.forget, error);
        throw error;
      } finally { node.pending.delete(opening); retire(node); }
    },
    async readdir(ino, dh, offset, maximum, supplied) {
      const options = directoryOptions(supplied);
      options.signal?.throwIfAborted();
      const held = directoryHandle(ino, dh);
      const reading = held.queue.then(() => directoryPage(held, offset, maximum, options)).catch(error => {
        if (maximum !== 0 && held.last?.cursor.phase === "descriptors") {
          const { iterator: ignoredIterator, ...cursor } = held.last.cursor;
          held.last = { ordinal: held.last.ordinal, cursor };
        }
        throw error;
      });
      held.queue = reading.then(() => {}, () => {});
      held.pending.add(reading);
      try { return await reading; }
      finally { held.pending.delete(reading); }
    },
    async fsyncdir(ino, dh, dataOnly, supplied) {
      const options = directoryOptions(supplied);
      options.signal?.throwIfAborted();
      const held = directoryHandle(ino, dh), underlying = held.backing;
      if (typeof dataOnly !== "boolean") fail("EINVAL");
      if (!underlying || !backing?.fsyncdir) return fail("ENOTSUP");
      const syncing = Promise.resolve().then(() => dispatch(backing.fsyncdir!, options, underlying.ino, underlying.dh, dataOnly, options));
      held.pending.add(syncing);
      try { await syncing; } finally { held.pending.delete(syncing); }
    },
    async releasedir(ino, dh) {
      const held = directoryHandle(ino, dh);
      directories.delete(dh);
      try {
        await Promise.allSettled([...held.pending]);
        if (held.backing) await backing!.releasedir(held.backing.ino, held.backing.dh);
      } finally { held.checkpoints.clear(); delete held.last; held.node.opens--; retire(held.node); }
    },
    async confirmFollow(proof, options = {}) {
      options.signal?.throwIfAborted();
      const link = inode(proof.link.ino), held = link.followParent;
      const root = inode(proof.root).backing ?? (held?.virtual === proof.root ? held.directory.ino : undefined);
      const parent = inode(proof.link.parent).backing ?? (held?.virtual === proof.link.parent ? held.directory.ino : undefined);
      const ino = link.backing;
      if (root === undefined || parent === undefined || ino === undefined) return fail("EACCES");
      const confirm = backing!.confirmFollow;
      if (confirm) await dispatch(confirm, options, { ...proof, root, link: { ...proof.link, parent, ino } }, options);
    },
    async readlink(ino, options = {}) {
      options.signal?.throwIfAborted();
      const node = inode(ino);
      if (node.backing === undefined) fail("EINVAL");
      return dispatch(backing!.readlink!, options, node.backing, options);
    },
  };
  const core: FuseFileSystem = {
    root: operations.root,
    ...(operations.pathLimits === undefined ? {} : { pathLimits: operations.pathLimits }),
    lookup: (parent, name, options) => invoke(() => operations.lookup(parent, name, options), parent),
    forget: (ino, count) => invoke(() => operations.forget(ino, count)),
    getattr: (ino, fh, options) => invoke(() => operations.getattr(ino, fh, options), ino, fh),
    getpath: (ino, options) => invoke(() => operations.getpath!(ino, options), ino),
    getxattr: (ino, name, options) => invoke(() => operations.getxattr!(ino, name, options), ino),
    listxattr: (ino, options) => invoke(() => operations.listxattr!(ino, options), ino),
    setIoFlags: (ino, fh, flags, options) => invoke(() => operations.setIoFlags!(ino, fh, flags, options), ino, fh),
    getlk: (ino, fh, owner, lock, options) => invoke(() => operations.getlk!(ino, fh, owner, { ...lock }, options), ino, fh),
    setlk: (ino, fh, owner, lock, options) => invoke(() => operations.setlk!(ino, fh, owner, { ...lock }, options), ino, fh),
    releaseLocks: (ino, fh, owner) => invoke(() => operations.releaseLocks!(ino, fh, owner), ino, fh),
    ioctl: (ino, fh, operation, input, options) => invoke(() => operations.ioctl!(ino, fh, operation, input, options), ino, fh),
    access: (ino, mask, options) => invoke(() => operations.access(ino, mask, options), ino),
    openReadRange: (ino, start, endExclusive, options) => invoke(() => operations.openReadRange!(ino, start, endExclusive, options), ino),
    readAll: (ino, maxBytes, options) => invoke(() => operations.readAll!(ino, maxBytes, options), ino),
    statChild: (parent, name, options) => invoke(() => operations.statChild!(parent, name, options), parent),
    statChildren: (parent, names, options) => invoke(() => operations.statChildren!(parent, names, options), parent),
    scanTree: (ino, maxEntries, maxDepth, options) => invoke(() => operations.scanTree!(ino, maxEntries, maxDepth, options), ino),
    searchCandidates: (ino, query, options) => invoke(() => operations.searchCandidates!(ino, query, options), ino),
    readdirChild: (parent, name, maxEntries, options) => invoke(() => operations.readdirChild!(parent, name, maxEntries, options), parent),
    readChild: (parent, name, maxBytes, options) => invoke(() => operations.readChild!(parent, name, maxBytes, options), parent),
    writeChild: (parent, name, bytes, options) => invoke(() => operations.writeChild!(parent, name, bytes, options), parent),
    openSnapshot: (ino, options) => invoke(() => operations.openSnapshot!(ino, options), ino),
    open: (ino, options) => invoke(() => operations.open(ino, options), ino),
    fileInfo: (ino, fh, options) => invoke(() => operations.fileInfo!(ino, fh, options), ino, fh),
    seekEnd: (ino, fh, options) => invoke(() => operations.seekEnd!(ino, fh, options), ino, fh),
    probeRead: (ino, fh, options) => invoke(() => operations.probeRead!(ino, fh, options), ino, fh),
    read: (ino, fh, offset, size, options) => invoke(() => operations.read(ino, fh, offset, size, options), ino, fh),
    write: (ino, fh, offset, bytes, options) => invoke(() => operations.write!(ino, fh, offset, bytes, options), ino, fh),
    append: (ino, fh, bytes, options) => invoke(() => operations.append!(ino, fh, bytes, options), ino, fh),
    setattr: (ino, changes, fh, options) => invoke(() => operations.setattr!(ino, changes, fh, options), ino, fh),
    flush: (ino, fh, options) => invoke(() => operations.flush!(ino, fh, options), ino, fh),
    fsync: (ino, fh, dataOnly, options) => invoke(() => operations.fsync!(ino, fh, dataOnly, options), ino, fh),
    create: (parent, name, options) => invoke(() => operations.create!(parent, name, options), parent),
    createAnonymous: (parent, mode, options) => invoke(() => operations.createAnonymous!(parent, mode, options), parent),
    mkdir: (parent, name, mode, options) => invoke(() => operations.mkdir!(parent, name, mode, options), parent),
    symlink: (parent, name, target, options) => invoke(() => operations.symlink!(parent, name, target, options), parent),
    publish: (parent, name, source, options) => invoke(async () => {
      const controller = new AbortController();
      const cancellation = options.signal ? composeAbortSignals([options.signal, controller.signal]) : undefined;
      publications.add(controller);
      try {
        return await operations.publish!(parent, name, source, { ...options,
          signal: cancellation?.signal ?? controller.signal });
      } finally { publications.delete(controller); cancellation?.dispose(); }
    }, parent),
    publishBatch: (files, options = {}) => invoke(async () => {
      options.signal?.throwIfAborted();
      if (!Array.isArray(files)) fail("EINVAL");
      const targets = Array.from(files, (file: FuseBatchFile) => {
        if (!file) fail("EINVAL");
        return { ...file, ...mutationParent(file.parent, file.name) };
      });
      if (!backing?.publishBatch) fail("ENOTSUP");
      for (const binding of [...options.entries ?? [], ...options.ancestors ?? []]) {
        if (!(binding.name instanceof Uint8Array)) fail("EINVAL");
      }
      const controls = mutationOptions(options), held = new Set(targets.map(target => target.node));
      let settle!: () => void;
      const marker = new Promise<void>(resolve => { settle = resolve; });
      for (const node of held) node.pending.add(marker);
      const controller = new AbortController();
      const cancellation = options.signal ? composeAbortSignals([options.signal, controller.signal]) : undefined;
      publications.add(controller);
      try {
        const acquired = await dispatch(backing!.publishBatch!, controls,
          targets.map(({ node, name, ...file }) => ({ ...file, parent: node.backing!, name })),
          { ...controls, signal: cancellation?.signal ?? controller.signal });
        const entries: FuseEntry[] = [];
        try {
          for (const [index, entry] of acquired.entries()) entries.push(publish(entry, undefined, false, targets[index]!.node));
          return entries;
        } catch (error) {
          for (const entry of entries) await retireAcquired(() => operations.forget(entry.ino, 1), error);
          for (const entry of acquired.slice(entries.length)) await retireAcquired(() => backing!.forget(entry.ino, 1), error);
          throw error;
        }
      } finally {
        publications.delete(controller); cancellation?.dispose();
        for (const node of held) { node.pending.delete(marker); retire(node); } settle();
      }
    }),
    publishSymlink: (parent, name, target, options) => invoke(() => operations.publishSymlink!(parent, name, target, options), parent),
    unlink: (parent, name, options) => invoke(() => operations.unlink!(parent, name, options), parent),
    rmdir: (parent, name, options) => invoke(() => operations.rmdir!(parent, name, options), parent),
    removeTree: (parent, name, options) => invoke(() => operations.removeTree!(parent, name, options), parent),
    removeRecursive: (parent, name, options) => invoke(() => operations.removeRecursive!(parent, name, options), parent),
    prepareTreeCleanup: (parent, name, ino, options) => invoke(() => operations.prepareTreeCleanup!(parent, name, ino, options), parent),
    checkEntries: options => invoke(() => operations.checkEntries!(options)),
    checkTreeCleanup: (cleanup, ino, options) => invoke(() => operations.checkTreeCleanup!(cleanup, ino, options), ino),
    trashPut: (parent, name, options) => invoke(() => operations.trashPut!(parent, name, options), parent),
    trashList: (directory, options) => invoke(() => operations.trashList!(directory, options), directory),
    trashRestore: (directory, item, options) => invoke(() => operations.trashRestore!(directory, item, options), directory),
    rename: (parent, name, destination, newName, options) => invoke(() => operations.rename!(parent, name, destination, newName, options), parent),
    checkLink: (sourceParent, sourceName, targetParent, targetName, options) =>
      invoke(() => operations.checkLink!(sourceParent, sourceName, targetParent, targetName, options), sourceParent),
    link: (ino, parent, name, options) => invoke(() => operations.link!(ino, parent, name, options), ino),
    release: (ino, fh, options) => invoke(() => operations.release(ino, fh, options)),
    confirmFollow: (proof, options) => invoke(() => invoke(() => invoke(
      () => operations.confirmFollow!(proof, options), proof.link.ino), proof.link.parent), proof.root),
    readlink: (ino, options) => invoke(() => operations.readlink(ino, options), ino),
    opendir: (ino, options) => invoke(() => operations.opendir(ino, options), ino),
    readdir: (ino, dh, offset, maximum, options) => invoke(() => operations.readdir(ino, dh, offset, maximum, options), ino),
    fsyncdir: (ino, dh, dataOnly, options) => invoke(() => operations.fsyncdir!(ino, dh, dataOnly, options), ino),
    releasedir: (ino, dh) => invoke(() => operations.releasedir(ino, dh)),
    destroy: () => {
      if (destruction) return destruction;
      closed = true;
      for (const controller of publications) controller.abort(new FsError("EBADF"));
      destruction = Promise.resolve().then(async () => {
        await Promise.allSettled([...active]);
        const restored = await Promise.allSettled([...modeRestores].map(lease => lease.restore()));
        const released = await Promise.allSettled([...handles].map(([fh, held]) => operations.release(held.node.token, fh, { discard: true })));
        const directoryReleases = await Promise.allSettled([...directories].map(([dh, held]) => operations.releasedir(held.node.token, dh)));
        const forgotten = await Promise.allSettled([...nodes.values()].filter(node => node.references > 0)
          .map(node => operations.forget(node.token, node.references)));
        nodes.clear();
        byBacking.clear();
        deviceDirectories.clear();
        virtual.clear();
        if (cleanupFailure) throw cleanupFailure.reason;
        const failure = [...restored, ...released, ...directoryReleases, ...forgotten].find(result => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
      });
      return destruction;
    },
  };
  for (const method of ["getlk", "setlk", "releaseLocks", "getxattr", "listxattr", "ioctl", "setIoFlags", "getpath", "statChild", "statChildren", "readdirChild", "scanTree", "searchCandidates", "readAll", "readChild", "writeChild", "setattr", "create", "mkdir", "unlink", "rmdir", "removeTree", "removeRecursive", "prepareTreeCleanup", "checkTreeCleanup", "checkEntries", "trashPut", "trashList", "trashRestore", "rename", "checkLink", "link", "symlink", "publish", "publishBatch", "publishSymlink"] as const) {
    if (!backing?.[method] && (backing || method !== "getpath")) delete core[method];
  }
  const inspection = backing && fuseAtomicInspections.get(backing);
  if (inspection) {
    const inspect = (ino: FuseInode): Node => {
      if (closed) fail("EBADF");
      return inode(ino);
    };
    const parentBacking = (parent: FuseInode, name: Uint8Array): FuseInode => {
      const node = inspect(parent);
      // Synthetic names and descriptor sources have no synchronous revision proof.
      if (node.backing === undefined || node.deviceDirectory || shadowed(node, name)) fail("ENOTSUP");
      return node.backing;
    };
    fuseAtomicInspections.set(core, {
      getattr(ino) {
        const node = inspect(ino);
        if (node.source) fail("ENOTSUP");
        return node.backing === undefined ? virtualStat(node, core) : inspection.getattr(node.backing);
      },
      lookup(parent, name) { return inspection.lookup(parentBacking(parent, name), name); },
      matches(parent, name, ino) {
        const node = inspect(ino), parentInode = parentBacking(parent, name);
        return node.backing !== undefined && inspection.matches(parentInode, name, node.backing);
      },
    });
  }
  registerFuseIdentity(core, (ino, options) => invoke(async () => {
    const node = inode(ino), retained = node.source?.backing;
    if (retained) return resolveFuseIdentity(retained.fs, retained.ino, options);
    return node.backing === undefined ? { domain: core, node, isolated: true } : resolveFuseIdentity(backing!, node.backing, options);
  }, ino));
  core.sameInode = (ino, other, options = {}) => invoke(() => invoke(async () => {
    options.signal?.throwIfAborted();
    const left = inode(ino), right = inode(other);
    const leftRetained = left.source?.backing, rightRetained = right.source?.backing;
    const leftInode = leftRetained?.ino ?? left.backing, rightInode = rightRetained?.ino ?? right.backing;
    options.signal?.throwIfAborted();
    if (leftInode === undefined || rightInode === undefined) return left === right;
    return compareFuseInodes(leftRetained?.fs ?? backing!, leftInode, rightRetained?.fs ?? backing!, rightInode, options);
  }, other), ino);
  if (backing) {
    inheritFuseRuntimeIdentity(core, backing);
  }
  let lastBackingRevision: object | undefined, lastProjectionRevision: object | undefined, revision: object | undefined;
  Object.defineProperty(core, "metadataRevision", { get: () => {
    if (closed || descriptors) return undefined;
    const backingRevision = backing?.metadataRevision;
    if (!projectionRoot || backingRevision === undefined) return backingRevision;
    const projectedRevision = projectionRevision?.();
    if (projectedRevision === undefined) return undefined;
    if (backingRevision !== lastBackingRevision || projectedRevision !== lastProjectionRevision) {
      lastBackingRevision = backingRevision;
      lastProjectionRevision = projectedRevision;
      revision = {};
    }
    return revision;
  } });
  return core;
}
