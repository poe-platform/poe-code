import { FsError } from "../../contracts/errors.js";
import type { FuseDirectoryEntry, FuseDirectoryHandle, FuseDirectoryPage, ResolvedFusePath, FuseEntry, FuseFileHandle, FuseFileSystem, FuseInode } from "../../contracts/fuse.js";
import type { ExactFileStat, OpenFileObjectOptions } from "../../contracts/object.js";
import { fileOffset } from "../../contracts/object.js";
import type { FsOptions } from "../../contracts/filesystem.js";
import { resolveFusePath } from "../fuse-runtime.js";
import { createDeviceYield, readDeviceBytes } from "./stream.js";
import { deviceNames } from "./path.js";

export interface FuseDescriptorSource {
  readonly identity: object;
  getattr(options?: FsOptions): Promise<ExactFileStat>;
  access(mask: number, options?: FsOptions): Promise<void>;
  open(options?: OpenFileObjectOptions): Promise<{
    read(offset: bigint, size: number, options?: FsOptions): Promise<Uint8Array>;
    write?(offset: bigint, bytes: Uint8Array, options?: FsOptions): Promise<number>;
    append?(bytes: Uint8Array, options?: FsOptions): Promise<number>;
    flush?(options?: FsOptions): Promise<void>;
    fsync?(dataOnly: boolean, options?: FsOptions): Promise<void>;
    release(): Promise<void>;
  }>;
}

type DeviceName = typeof deviceNames[number];
interface Node {
  token: FuseInode;
  kind: "root" | "backing" | "directory" | "descriptors" | "descriptor" | DeviceName;
  source?: FuseDescriptorSource;
  backing?: FuseInode;
  references: number;
  backingReferences: number;
  borrowedBoundaries: number;
  entryBoundaries: Set<Node>;
  opens: number;
  pending: Set<Promise<unknown>>;
}
interface Handle {
  node: Node;
  backing?: FuseFileHandle;
  descriptor?: Awaited<ReturnType<FuseDescriptorSource["open"]>>;
  access: OpenFileObjectOptions["access"];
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
function virtualStat(node: Node): ExactFileStat {
  const directory = node.kind === "directory" || node.kind === "descriptors";
  return { type: directory ? "directory" : "character", size: 0n, allocatedBytes: 0n,
    mode: directory ? 0o040755 : 0o020666, uid: 0, gid: 0, nlink: directory ? 2n : 1n,
    atimeNs: 0n, mtimeNs: 0n, ctimeNs: 0n };
}
function fail(code: "EBADF" | "EINVAL" | "ENOTDIR" | "EISDIR" | "EACCES" | "ENOTSUP" | "ENAMETOOLONG" | "ENOENT" | "EAGAIN" | "ENOSPC" | "EIO"): never {
  throw new FsError(code);
}

/** Overlay virtual devices on native inode operations, never on backing paths. */
export function createDeviceFuseFileSystem(backing: FuseFileSystem,
  descriptors?: { get(fd: number): FuseDescriptorSource | undefined; keys(): Iterable<number> }): FuseFileSystem {
  const nodes = new Map<FuseInode, Node>();
  const byBacking = new Map<FuseInode, Node>();
  const qualified = new WeakMap<FuseInode, FuseInode>();
  const virtual = new Map<Node["kind"] | object, Node>();
  const handles = new Map<FuseFileHandle, Handle>();
  const directories = new Map<FuseDirectoryHandle, DirectoryHandle>();
  const active = new Set<Promise<void>>();
  const publicationAbort = new AbortController();
  let closed = false;
  let destruction: Promise<void> | undefined;
  let cleanupFailure: { reason: unknown } | undefined;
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
  const allocate = (kind: Node["kind"], ino?: FuseInode, source?: FuseDescriptorSource): Node => {
    const token = ino === undefined ? {} as FuseInode : qualified.get(ino) ?? {} as FuseInode;
    if (ino !== undefined) qualified.set(ino, token);
    const node: Node = { token, kind, ...(ino === undefined ? {} : { backing: ino }), ...(source === undefined ? {} : { source }),
      references: 0, backingReferences: 0, borrowedBoundaries: 0, entryBoundaries: new Set(), opens: 0, pending: new Set() };
    nodes.set(node.token, node);
    if (ino !== undefined) byBacking.set(ino, node);
    else virtual.set(source?.identity ?? kind, node);
    return node;
  };
  const root = allocate("root", backing.root);
  const retire = (node: Node): void => {
    if (node === root || node.references || node.borrowedBoundaries || node.opens || node.pending.size) return;
    nodes.delete(node.token);
    if (node.backing !== undefined) byBacking.delete(node.backing);
    else virtual.delete(node.source?.identity ?? node.kind);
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
  const publish = (entry: FuseEntry): FuseEntry => {
    const node = byBacking.get(entry.ino) ?? allocate("backing", entry.ino);
    node.references++;
    node.backingReferences++;
    let boundary: FuseInode | undefined;
    if (entry.boundary !== undefined) {
      const held = byBacking.get(entry.boundary) ?? allocate("backing", entry.boundary);
      boundary = held.token;
      if (held !== node && held !== root && !node.entryBoundaries.has(held)) {
        held.borrowedBoundaries++;
        node.entryBoundaries.add(held);
      }
    }
    return { ino: node.token, attr: entry.attr, ...(boundary === undefined ? {} : { boundary }) };
  };
  const virtualEntry = async (node: Node, options: FsOptions): Promise<FuseEntry> => {
    const acquiring = (async () => node === root ? await backing.getattr(backing.root, undefined, options)
      : node.source ? await node.source.getattr(options) : virtualStat(node))();
    node.pending.add(acquiring);
    try {
      const attr = await acquiring;
      options.signal?.throwIfAborted();
      node.references++;
      // Synthetic devices belong to this view's borrowed root domain.
      return { ino: node.token, attr, boundary: root.token };
    } finally { node.pending.delete(acquiring); retire(node); }
  };
  const descriptorEntry = (fd: number, options: FsOptions): Promise<FuseEntry> => {
    const source = descriptors!.get(fd);
    if (!source) fail("ENOENT");
    return virtualEntry(virtual.get(source.identity) ?? allocate("descriptor", undefined, source), options);
  };
  const directoryOptions = (options: FsOptions = {}): FsOptions => {
    const { signal, pathLimits } = options;
    return { ...(signal === undefined ? {} : { signal }), ...(pathLimits === undefined ? {} : { pathLimits: { ...pathLimits } }) };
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
  const syntheticNames = (node: Node): readonly string[] => node === root ? ["dev"]
    : node.kind === "directory" ? descriptors ? ["fd", "stdin", "stdout", "stderr"] : deviceNames : [];
  const shadowed = (node: Node, name: Uint8Array): boolean => syntheticNames(node).some(value => named(name, value))
    || node.kind === "descriptors" && name.length > 0 && name.every(byte => byte >= 48 && byte <= 57);
  const readBackingPage = async (held: DirectoryHandle, offset: bigint, maximum: number, options: FsOptions): Promise<FuseDirectoryPage> => {
    options.signal?.throwIfAborted();
    const page = await backing.readdir(held.backing!.ino, held.backing!.dh, offset, maximum, options);
    options.signal?.throwIfAborted();
    if (!page || !Array.isArray(page.entries) || typeof page.eof !== "boolean" || page.entries.length > maximum
      || (maximum === 0 ? page.eof : !page.entries.length && !page.eof)) fail("EIO");
    let previous = offset;
    for (const entry of page.entries) {
      if (entry === null || typeof entry !== "object") fail("EIO");
      const { name, type, nextOffset } = entry;
      if (!(name instanceof Uint8Array) || !name.length || name.includes(0) || name.includes(47) || named(name, ".") || named(name, "..")
        || !["file", "directory", "symlink", "character", "fifo", "socket"].includes(type)
        || typeof nextOffset !== "bigint" || nextOffset <= 0n || nextOffset > 0xffffffffffffffffn || nextOffset === previous) fail("EIO");
      previous = nextOffset;
    }
    return page;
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
      const names = syntheticNames(held.node);
      for (let index = cursor.index; index < names.length; index++) {
        const name = names[index]!;
        cursor = { phase: "synthetic", index: index + 1 };
        let type: ExactFileStat["type"] = name === "dev" || name === "fd" ? "directory" : "character";
        if (descriptors && held.node.kind === "directory" && index > 0) {
          const source = descriptors.get(index - 1); if (!source) continue;
          let attr: ExactFileStat;
          try { attr = await source.getattr(options); }
          catch (error) { options.signal?.throwIfAborted(); if (descriptors.get(index - 1)?.identity !== source.identity) continue; throw error; }
          options.signal?.throwIfAborted();
          if (descriptors.get(index - 1)?.identity !== source.identity) continue;
          type = attr.type;
        }
        emit(encode(name), type);
        if (entries.length === maximum) return { page: { entries, eof: index + 1 === names.length && held.backing === undefined }, position: { ordinal, cursor } };
      }
      cursor = { phase: "backing", offset: 0n, anchor: 0n, distance: 0n, power: 1n };
    }
    if (cursor.phase === "descriptors") {
      if (cursor.fd !== undefined && descriptors!.get(cursor.fd)?.identity !== cursor.identity) fail("EAGAIN");
      const iterator = cursor.iterator ?? descriptors!.keys()[Symbol.iterator]();
      if (cursor.iterator === undefined && cursor.fd !== undefined) {
        for (;;) {
          const next = iterator.next();
          if (next.done) fail("EAGAIN");
          if (!Number.isSafeInteger(next.value) || next.value < 0) fail("EIO");
          if (next.value === cursor.fd) break;
        }
      }
      for (let next = iterator.next(); !next.done; next = iterator.next()) {
        const fd = next.value;
        if (!Number.isSafeInteger(fd) || fd < 0) fail("EIO");
        const source = descriptors!.get(fd); if (!source) continue;
        let attr: ExactFileStat;
        try { attr = await source.getattr(options); }
        catch (error) { options.signal?.throwIfAborted(); if (descriptors!.get(fd)?.identity !== source.identity) continue; throw error; }
        options.signal?.throwIfAborted();
        if (descriptors!.get(fd)?.identity !== source.identity) continue;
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
        if (!shadowed(held.node, name)) emit(name, type);
      }
      if (page.eof) return { page: { entries, eof: true }, position: { ordinal, cursor } };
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
      if (cursor?.phase === "descriptors" && cursor.fd !== undefined && descriptors!.get(cursor.fd)?.identity !== cursor.identity) fail("EAGAIN");
      // Issued ordinals remain locally valid after checkpoint eviction. A zero
      // lower read validates the retained directory's authority without replay.
      if (held.backing) await readBackingPage(held, cursor?.phase === "backing" ? cursor.offset : 0n, 0, options);
      return { entries: [], eof: false };
    }
    let position: DirectoryPosition = { ordinal: 0n, cursor: held.node.kind === "backing"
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
    if (node.backing === undefined) fail("EACCES");
    if (node === root && named(name, "dev")) throw new FsError("EBUSY");
    return { node, name };
  };
  const operations: Omit<FuseFileSystem, "destroy"> = {
    root: root.token,
    ...(backing.pathLimits === undefined ? {} : { pathLimits: backing.pathLimits }),
    async lookup(parent, input, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      if (!(input instanceof Uint8Array) || !input.length || input.includes(0) || input.includes(47)) fail("EINVAL");
      const name = new Uint8Array(input);
      if (named(name, ".") || named(name, "..")) fail("EINVAL");
      const node = inode(parent);
      if (node.kind !== "backing" && node.kind !== "root" && node.kind !== "directory" && node.kind !== "descriptors") fail("ENOTDIR");
      if (node === root && named(name, "dev")) {
        await backing.access(backing.root, 1, options);
        options.signal?.throwIfAborted();
        return virtualEntry(virtual.get("directory") ?? allocate("directory"), options);
      }
      if (node.kind === "directory" || node.kind === "descriptors") {
        if (descriptors) {
          if (node.kind === "directory") {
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
          const device = deviceNames.find(candidate => named(name, candidate));
          if (device) return virtualEntry(virtual.get(device) ?? allocate(device), options);
        }
        // Synthetic directories route ordinary children through retained lower
        // directory identities; they never reopen files by pathname.
        let directory: ResolvedFusePath;
        try { directory = await resolveFusePath(backing, node.kind === "descriptors" ? "/dev/fd" : "/dev", options); }
        catch (error) { if (error instanceof FsError && error.code === "ENOTDIR") fail("ENOENT"); throw error; }
        let entry: FuseEntry | undefined;
        try {
          entry = await backing.lookup(directory.ino, name, options);
          options.signal?.throwIfAborted();
          await directory.forget();
          return publish(entry);
        } catch (error) {
          if (entry) await retireAcquired(() => backing.forget(entry!.ino, 1), error);
          await retireAcquired(directory.forget, error);
          if (error instanceof FsError && error.code === "ENOTDIR") fail("ENOENT");
          throw error;
        }
      }
      const entry = await backing.lookup(node.backing!, name, options);
      if (options.signal?.aborted) {
        await retireAcquired(() => backing.forget(entry.ino, 1), options.signal.reason);
        options.signal.throwIfAborted();
      }
      return publish(entry);
    },
    async mkdir(parent, input, mode, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      const { node, name } = mutationParent(parent, input);
      if (!backing.mkdir) fail("ENOTSUP");
      const acquired = await backing.mkdir(node.backing!, name, mode, options);
      try {
        const entry = publish(acquired);
        return entry;
      } catch (error) {
        await retireAcquired(() => backing.forget(acquired.ino, 1), error);
        throw error;
      }
    },
    async symlink(parent, input, target, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      const { node, name } = mutationParent(parent, input);
      if (!backing.symlink) fail("ENOTSUP");
      const acquired = await backing.symlink(node.backing!, name, target, options);
      try {
        const entry = publish(acquired);
        return entry;
      } catch (error) {
        await retireAcquired(() => backing.forget(acquired.ino, 1), error);
        throw error;
      }
    },
    async publish(parent, input, source, options) {
      options = { ...options };
      options = { ...options, signal: options.signal ? AbortSignal.any([options.signal, publicationAbort.signal]) : publicationAbort.signal };
      options.signal?.throwIfAborted();
      const { node, name } = mutationParent(parent, input);
      if (!backing.publish) fail("ENOTSUP");
      const acquired = await backing.publish(node.backing!, name, source, options);
      try {
        const entry = publish(acquired);
        return entry;
      } catch (error) {
        await retireAcquired(() => backing.forget(acquired.ino, 1), error);
        throw error;
      }
    },
    async create(parent, input, options) {
      options = { ...options };
      options.signal?.throwIfAborted();
      const { node, name } = mutationParent(parent, input);
      if (!backing.create) fail("ENOTSUP");
      const acquired = await backing.create(node.backing!, name, options);
      try {
        const entry = publish(acquired);
        const fh = {} as FuseFileHandle, created = inode(entry.ino);
        handles.set(fh, { node: created, backing: acquired.fh, access: options.access ?? "write", yield: createDeviceYield(), pending: new Set() });
        created.opens++;
        return { ...entry, fh, creation: acquired.creation };
      } catch (error) {
        await retireAcquired(() => backing.release(acquired.ino, acquired.fh), error);
        await retireAcquired(() => backing.forget(acquired.ino, 1), error);
        throw error;
      }
    },
    async unlink(parent, input, options = {}) {
      options.signal?.throwIfAborted();
      const { node, name } = mutationParent(parent, input);
      if (!backing.unlink) fail("ENOTSUP");
      await backing.unlink(node.backing!, name, options);
    },
    async rmdir(parent, input, options = {}) {
      options.signal?.throwIfAborted();
      const { node, name } = mutationParent(parent, input);
      if (!backing.rmdir) fail("ENOTSUP");
      await backing.rmdir(node.backing!, name, options);
    },
    async rename(parent, input, destination, newInput, options = {}) {
      const source = mutationParent(parent, input), target = mutationParent(destination, newInput);
      options.signal?.throwIfAborted();
      if (!backing.rename) fail("ENOTSUP");
      await invoke(() => backing.rename!(source.node.backing!, source.name, target.node.backing!, target.name, options), destination);
    },
    async link(ino, parent, input, options = {}) {
      const source = inode(ino), { node, name } = mutationParent(parent, input);
      options.signal?.throwIfAborted();
      if (source.backing === undefined) throw new FsError("EPERM");
      if (!backing.link) fail("ENOTSUP");
      return invoke(async () => {
        const entry = await backing.link!(source.backing!, node.backing!, name, options);
        try { return publish(entry); }
        catch (error) { await retireAcquired(() => backing.forget(entry.ino, 1), error); throw error; }
      }, parent);
    },
    async forget(ino, count) {
      const node = inode(ino);
      if (!Number.isSafeInteger(count) || count < 0 || count > node.references) fail("EINVAL");
      if (!count) return;
      const forwarded = Math.min(count, node.backingReferences);
      node.references -= count;
      node.backingReferences -= forwarded;
      const admitted = [...node.pending];
      const pending = Promise.resolve().then(async () => {
        await Promise.allSettled(admitted);
        if (forwarded) await backing.forget(node.backing!, forwarded);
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
    async getattr(ino, fh, options = {}) {
      options.signal?.throwIfAborted();
      const held = fh === undefined ? undefined : handle(ino, fh);
      const node = held?.node ?? inode(ino);
      return node.backing !== undefined ? backing.getattr(node.backing, held?.backing, options)
        : node.source ? node.source.getattr(options) : virtualStat(node);
    },
    async access(ino, mask, options = {}) {
      options.signal?.throwIfAborted();
      if (!Number.isInteger(mask) || mask < 0 || mask > 7) fail("EINVAL");
      const node = inode(ino);
      if (node.backing !== undefined) return backing.access(node.backing, mask, options);
      if (node.source) return node.source.access(mask, options);
      if (node.kind === "directory" || node.kind === "descriptors" ? mask & 2 : mask & 1) fail("EACCES");
    },
    async open(ino, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      const node = inode(ino);
      const access = options.access ?? "read";
      if (!["read", "write", "readwrite"].includes(access)) fail("EINVAL");
      let acquired: FuseFileHandle | undefined;
      let descriptor: Awaited<ReturnType<FuseDescriptorSource["open"]>> | undefined;
      const opening = Promise.resolve().then(async () => {
        if (node.backing !== undefined) acquired = await backing.open(node.backing, options);
        else if (node.source) descriptor = await node.source.open(options);
        else {
          if (node.kind === "directory" || node.kind === "descriptors") fail("EISDIR");
          if (options.special !== "character") fail("ENOTSUP");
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
        if (acquired !== undefined) await retireAcquired(() => backing.release(node.backing!, acquired!), error);
        if (descriptor) await retireAcquired(descriptor.release, error);
        throw error;
      } finally { node.pending.delete(opening); retire(node); }
    },
    async read(ino, fh, offset, size, options = {}) {
      options = { ...options };
      options.signal?.throwIfAborted();
      const held = handle(ino, fh);
      if (held.access === "write") fail("EBADF");
      if (typeof offset !== "bigint" || !Number.isSafeInteger(size) || size < 0) fail("EINVAL");
      fileOffset(offset);
      if (held.backing !== undefined) return backing.read(held.node.backing!, held.backing, offset, size, options);
      if (held.descriptor) return held.descriptor.read(offset, size, options);
      if (held.node.kind === "null") return new Uint8Array();
      const length = Math.min(size, 65536);
      await held.yield(length, options.signal);
      handle(ino, fh);
      options.signal?.throwIfAborted();
      return readDeviceBytes(`/dev/${held.node.kind}`, length);
    },
    async write(ino, fh, offset, bytes, options = {}) {
      options.signal?.throwIfAborted();
      const held = handle(ino, fh);
      if (held.access === "read") fail("EBADF");
      if (!(bytes instanceof Uint8Array)) fail("EINVAL");
      if (typeof offset !== "bigint") fail("EINVAL");
      fileOffset(offset);
      if (held.backing !== undefined) {
        if (!backing.write) fail("ENOTSUP");
        return backing.write(held.node.backing!, held.backing, offset, bytes, options);
      }
      if (held.descriptor) {
        if (!held.descriptor.write) fail("ENOTSUP");
        return held.descriptor.write(offset, bytes, options);
      }
      return bytes.length;
    },
    async append(ino, fh, bytes, options = {}) {
      options.signal?.throwIfAborted();
      const held = handle(ino, fh);
      if (held.access === "read") fail("EBADF");
      if (!(bytes instanceof Uint8Array)) fail("EINVAL");
      if (held.backing !== undefined) {
        if (!backing.append) fail("ENOTSUP");
        return backing.append(held.node.backing!, held.backing, bytes, options);
      }
      if (held.descriptor) {
        if (!held.descriptor.append) fail("ENOTSUP");
        return held.descriptor.append(bytes, options);
      }
      return bytes.length;
    },
    async setattr(ino, changes, fh, options = {}) {
      options.signal?.throwIfAborted();
      const held = fh === undefined ? undefined : handle(ino, fh), node = held?.node ?? inode(ino);
      if (node.backing === undefined || !backing.setattr) fail("ENOTSUP");
      return backing.setattr(node.backing, changes, held?.backing, options);
    },
    async flush(ino, fh, options = {}) {
      options.signal?.throwIfAborted();
      const held = handle(ino, fh);
      if (held.backing !== undefined) {
        if (!backing.flush) fail("ENOTSUP");
        return backing.flush(held.node.backing!, held.backing, options);
      }
      await held.descriptor?.flush?.(options);
    },
    async fsync(ino, fh, dataOnly, options = {}) {
      options.signal?.throwIfAborted();
      const held = handle(ino, fh);
      if (typeof dataOnly !== "boolean") fail("EINVAL");
      if (held.backing !== undefined) {
        if (!backing.fsync) fail("ENOTSUP");
        return backing.fsync(held.node.backing!, held.backing, dataOnly, options);
      }
      if (held.descriptor) {
        if (!held.descriptor.fsync) fail("ENOTSUP");
        await held.descriptor.fsync(dataOnly, options);
      } else fail("ENOTSUP");
    },
    async release(ino, fh) {
      const held = typeof fh === "object" && fh !== null ? handles.get(fh) : undefined;
      if (!held || held.node.token !== ino) fail("EBADF");
      handles.delete(fh);
      return held.closing = (async () => {
        try {
          await Promise.allSettled([...held.pending]);
          if (held.backing !== undefined) await backing.release(held.node.backing!, held.backing);
          if (held.descriptor) await held.descriptor.release();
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
        if (target === undefined) {
          try { retained = await resolveFusePath(backing, node.kind === "descriptors" ? "/dev/fd" : "/dev", options); target = retained.ino; }
          catch (error) { if (!(error instanceof FsError) || error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error; }
        }
        if (target !== undefined) {
          try { acquired = { ino: target, dh: await backing.opendir(target, options) }; }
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
        directories.set(dh, { node, ...(acquired === undefined ? {} : { backing: acquired }), pending: new Set(), checkpoints: new Map(), highWater: 0n, queue: Promise.resolve() });
        node.opens++;
        return dh;
      } catch (error) {
        if (acquired) await retireAcquired(() => backing.releasedir(acquired!.ino, acquired!.dh), error);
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
    async releasedir(ino, dh) {
      const held = directoryHandle(ino, dh);
      directories.delete(dh);
      try {
        await Promise.allSettled([...held.pending]);
        if (held.backing) await backing.releasedir(held.backing.ino, held.backing.dh);
      } finally { held.checkpoints.clear(); delete held.last; held.node.opens--; retire(held.node); }
    },
    async readlink(ino, options = {}) {
      options.signal?.throwIfAborted();
      const node = inode(ino);
      if (node.backing === undefined) fail("EINVAL");
      return backing.readlink(node.backing, options);
    },
  };
  const core: FuseFileSystem = {
    root: operations.root,
    ...(operations.pathLimits === undefined ? {} : { pathLimits: operations.pathLimits }),
    lookup: (parent, name, options) => invoke(() => operations.lookup(parent, name, options), parent),
    forget: (ino, count) => invoke(() => operations.forget(ino, count)),
    getattr: (ino, fh, options) => invoke(() => operations.getattr(ino, fh, options), ino, fh),
    access: (ino, mask, options) => invoke(() => operations.access(ino, mask, options), ino),
    open: (ino, options) => invoke(() => operations.open(ino, options), ino),
    read: (ino, fh, offset, size, options) => invoke(() => operations.read(ino, fh, offset, size, options), ino, fh),
    write: (ino, fh, offset, bytes, options) => invoke(() => operations.write!(ino, fh, offset, bytes, options), ino, fh),
    append: (ino, fh, bytes, options) => invoke(() => operations.append!(ino, fh, bytes, options), ino, fh),
    setattr: (ino, changes, fh, options) => invoke(() => operations.setattr!(ino, changes, fh, options), ino, fh),
    flush: (ino, fh, options) => invoke(() => operations.flush!(ino, fh, options), ino, fh),
    fsync: (ino, fh, dataOnly, options) => invoke(() => operations.fsync!(ino, fh, dataOnly, options), ino, fh),
    create: (parent, name, options) => invoke(() => operations.create!(parent, name, options), parent),
    mkdir: (parent, name, mode, options) => invoke(() => operations.mkdir!(parent, name, mode, options), parent),
    symlink: (parent, name, target, options) => invoke(() => operations.symlink!(parent, name, target, options), parent),
    publish: (parent, name, source, options) => invoke(() => operations.publish!(parent, name, source, options), parent),
    unlink: (parent, name, options) => invoke(() => operations.unlink!(parent, name, options), parent),
    rmdir: (parent, name, options) => invoke(() => operations.rmdir!(parent, name, options), parent),
    rename: (parent, name, destination, newName, options) => invoke(() => operations.rename!(parent, name, destination, newName, options), parent),
    link: (ino, parent, name, options) => invoke(() => operations.link!(ino, parent, name, options), ino),
    release: (ino, fh) => invoke(() => operations.release(ino, fh)),
    readlink: (ino, options) => invoke(() => operations.readlink(ino, options), ino),
    opendir: (ino, options) => invoke(() => operations.opendir(ino, options), ino),
    readdir: (ino, dh, offset, maximum, options) => invoke(() => operations.readdir(ino, dh, offset, maximum, options), ino),
    releasedir: (ino, dh) => invoke(() => operations.releasedir(ino, dh)),
    destroy: () => {
      if (destruction) return destruction;
      closed = true;
      publicationAbort.abort(new FsError("EBADF"));
      destruction = Promise.resolve().then(async () => {
        await Promise.allSettled([...active]);
        const released = await Promise.allSettled([...handles].map(([fh, held]) => operations.release(held.node.token, fh)));
        const directoryReleases = await Promise.allSettled([...directories].map(([dh, held]) => operations.releasedir(held.node.token, dh)));
        const forgotten = await Promise.allSettled([...nodes.values()].filter(node => node.references > 0)
          .map(node => operations.forget(node.token, node.references)));
        nodes.clear();
        byBacking.clear();
        virtual.clear();
        if (cleanupFailure) throw cleanupFailure.reason;
        const failure = [...released, ...directoryReleases, ...forgotten].find(result => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
      });
      return destruction;
    },
  };
  for (const method of ["create", "mkdir", "unlink", "rmdir", "rename", "link", "symlink", "publish"] as const) {
    if (!backing[method]) delete core[method];
  }
  return core;
}
