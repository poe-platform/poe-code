import { Buffer } from "node:buffer";
import type { Volume } from "memfs";
import { FsError, type FuseFileSystem, type FuseInode, type FuseFileHandle, type FuseDirectoryHandle, type FuseStat, type FuseEntryMutationOptions, type FsOptions } from "@poe-code/safe-fs/core";

type Link = Volume["_core"]["root"];
type Node = Link["node"];
interface Inode { token: FuseInode; node: Node; directory?: Link; references: number; handles: number }
interface FileHandle { inode: Inode; access: "read" | "write" | "readwrite" }
interface DirectoryHandle { inode: Inode; cursor: MapIterator<[string, Link | undefined]>; offset: bigint }
const encoder = new TextEncoder(), decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
function fail(code: ConstructorParameters<typeof FsError>[0]): never { throw new FsError(code); }
function component(bytes: Uint8Array): string {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.includes(0) || bytes.includes(47)) fail("EINVAL");
  let name: string;
  try { name = decoder.decode(bytes); } catch { return fail("EINVAL"); }
  if (name === "." || name === "..") fail("EINVAL");
  return name;
}
function permissions(node: Node, mask: number): void {
  if (!Number.isInteger(mask) || mask < 0 || mask > 7) fail("EINVAL");
  if (mask & 4 && !node.canRead() || mask & 2 && !node.canWrite() || mask & 1 && !node.canExecute()) fail("EACCES");
}
function mode(value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > 0o7777) fail("EINVAL");
  return value;
}
function position(value: bigint): number {
  if (typeof value !== "bigint" || value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) fail("EINVAL");
  return Number(value);
}
function type(node: Node): FuseStat["type"] {
  if (node.isFile()) return "file";
  if (node.isDirectory()) return "directory";
  if (node.isSymlink()) return "symlink";
  return fail("ENOTSUP");
}
function stat(node: Node): FuseStat {
  return { type: type(node), size: BigInt(node.getSize()), mode: node.mode, nlink: BigInt(node.nlink), uid: node.uid, gid: node.gid,
    atimeNs: BigInt(node.atime.getTime()) * 1_000_000n, mtimeNs: BigInt(node.mtime.getTime()) * 1_000_000n, ctimeNs: BigInt(node.ctime.getTime()) * 1_000_000n,
    atomicPublication: false, conditionalRemoval: false, permissions: true };
}
function mutation(options: FuseEntryMutationOptions): void {
  if (options.expected !== undefined || options.entries?.length || options.ancestors?.length) fail("ENOTSUP");
}

/** The pinned provider and this core share memfs storage. Authority is retained
 * Link/Node identity, never a pathname or memfs's reusable numeric inode ID.
 * Resetting the borrowed volume revokes this core; construct a new core afterward. */
export function createMemfsFuseFileSystem(volume: Volume): FuseFileSystem {
  const storage = volume._core, rootLink = storage.root;
  if (!(rootLink.children instanceof Map) || typeof storage.createLink !== "function" || typeof storage.deleteLink !== "function"
    || typeof rootLink.node.read !== "function" || typeof rootLink.node.write !== "function") throw new Error("Pinned memfs inode storage changed");
  const inodes = new Map<FuseInode, Inode>(), identities = new Map<Node | Link, Inode>();
  const files = new Map<FuseFileHandle, FileHandle>(), directories = new Map<FuseDirectoryHandle, DirectoryHandle>();
  const active = new Set<Promise<void>>();
  let closed = false, destruction: Promise<void> | undefined;
  const own = (link: Link): Inode => {
    const node = link.node, identity = node.isDirectory() ? link : node;
    let held = identities.get(identity);
    if (!held) {
      held = { token: Object.freeze({}) as FuseInode, node, ...(node.isDirectory() ? { directory: link } : {}), references: 0, handles: 0 };
      identities.set(identity, held); inodes.set(held.token, held);
    }
    return held;
  };
  const root = own(rootLink);
  const retire = (held: Inode): void => {
    if (held === root || held.references || held.handles) return;
    inodes.delete(held.token); identities.delete(held.directory ?? held.node);
  };
  const run = async <T>(options: FsOptions, action: () => T): Promise<T> => {
    if (closed || storage.root !== rootLink) fail("EBADF");
    options.signal?.throwIfAborted();
    let settle!: () => void;
    const pending = new Promise<void>(resolve => { settle = resolve; });
    active.add(pending);
    try { return action(); }
    finally { active.delete(pending); settle(); }
  };
  const inode = (ino: FuseInode): Inode => inodes.get(ino) ?? fail("EBADF");
  const directory = (ino: FuseInode, mask: number): Link => {
    const held = inode(ino), link = held.directory;
    if (!link) fail("ENOTDIR");
    permissions(held.node, mask);
    return link;
  };
  const parent = (ino: FuseInode): Link => {
    const link = directory(ino, 3);
    // Retained object ancestry prevents creation in detached directories.
    for (let current = link; current !== rootLink;) {
      const ancestor = current.parent;
      if (!ancestor || ancestor.children.get(current.name) !== current) fail("ENOENT");
      current = ancestor;
    }
    return link;
  };
  const entry = (link: Link) => {
    const held = own(link), attr = stat(held.node);
    if (held.references === Number.MAX_SAFE_INTEGER) fail("ENOSPC");
    held.references++;
    return { ino: held.token, attr };
  };
  const file = (ino: FuseInode, fh: FuseFileHandle): FileHandle => {
    const held = files.get(fh);
    if (!held || held.inode.token !== ino) fail("EBADF");
    return held;
  };
  const open = (held: Inode, access: "read" | "write" | "readwrite") => {
    if (!["read", "write", "readwrite"].includes(access)) fail("EINVAL");
    if (!held.node.isFile()) fail(held.node.isSymlink() ? "ELOOP" : "EISDIR");
    permissions(held.node, access === "read" ? 4 : access === "write" ? 2 : 6);
    const fh = Object.freeze({}) as FuseFileHandle;
    files.set(fh, { inode: held, access }); held.handles++;
    return fh;
  };
  const remove = (ino: FuseInode, bytes: Uint8Array, isDirectory: boolean, options: FuseEntryMutationOptions): void => {
    mutation(options);
    const name = component(bytes), link = parent(ino).children.get(name);
    if (!link) fail("ENOENT");
    if (link.node.isDirectory() !== isDirectory) fail(isDirectory ? "ENOTDIR" : "EISDIR");
    if (isDirectory && link.length) fail("ENOTEMPTY");
    storage.deleteLink(link);
    link.node.nlink = isDirectory ? 0 : link.node.nlink - 1;
    if (!link.node.nlink && storage.inodes[link.node.ino] === link.node) storage.deleteNode(link.node);
  };
  const core: FuseFileSystem = {
    root: root.token,
    destroy() {
      if (destruction) return destruction;
      closed = true;
      return destruction = Promise.resolve().then(async () => {
        await Promise.allSettled([...active]);
        files.clear(); directories.clear(); inodes.clear(); identities.clear();
      });
    },
    lookup(ino, bytes, options = {}) { return run(options, () => {
      const name = component(bytes), link = directory(ino, 1).children.get(name);
      if (!link) fail("ENOENT");
      return entry(link);
    }); },
    forget(ino, count) { return run({}, () => {
      const held = inode(ino);
      if (!Number.isSafeInteger(count) || count < 0 || count > held.references) fail("EINVAL");
      held.references -= count; retire(held);
    }); },
    sameInode(left, right, options = {}) { return run(options, () => inode(left).node === inode(right).node); },
    getattr(ino, fh, options = {}) { return run(options, () => {
      const node = fh === undefined ? inode(ino).node : file(ino, fh).inode.node;
      if (options.expected !== undefined) fail("ENOTSUP");
      return stat(node);
    }); },
    access(ino, mask, options = {}) { return run(options, () => {
      if (options.synchronization !== undefined) fail("ENOTSUP");
      permissions(inode(ino).node, mask);
    }); },
    open(ino, options = {}) { return run(options, () => {
      mutation(options);
      if (options.synchronization !== undefined || options.special !== undefined) fail("ENOTSUP");
      if (options.writeOperation !== undefined && options.writeOperation !== "write") fail("ENOTSUP");
      return open(inode(ino), options.access ?? "read");
    }); },
    fileInfo(ino, fh, options = {}) { return run(options, () => {
      file(ino, fh); return { seekable: true, wholeFile: true };
    }); },
    read(ino, fh, offset, length, options = {}) { return run(options, () => {
      const held = file(ino, fh), start = position(offset);
      if (held.access === "write") fail("EBADF");
      if (!Number.isSafeInteger(length) || length < 0) fail("EINVAL");
      const bytes = new Uint8Array(Math.min(length, Math.max(0, held.inode.node.getSize() - start)));
      const count = held.inode.node.read(bytes, 0, bytes.length, start);
      return bytes.subarray(0, count);
    }); },
    write(ino, fh, offset, bytes, options = {}) { return run(options, () => {
      mutation(options);
      const held = file(ino, fh), start = position(offset);
      if (held.access === "read") fail("EBADF");
      if (!(bytes instanceof Uint8Array) || !Number.isSafeInteger(start + bytes.length)) fail("EINVAL");
      return held.inode.node.write(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), 0, bytes.length, start);
    }); },
    setattr(ino, changes, fh, options = {}) { return run(options, () => {
      mutation(options);
      if (Object.keys(changes).some(key => key !== "size")) fail("ENOTSUP");
      const held = fh === undefined ? undefined : file(ino, fh), node = held?.inode.node ?? inode(ino).node;
      if (changes.size !== undefined) {
        if (!node.isFile()) fail("EISDIR");
        const size = position(changes.size);
        if (held) { if (held.access === "read") fail("EBADF"); }
        else permissions(node, 2);
        node.truncate(size);
      }
      return stat(node);
    }); },
    release(ino, fh) { return run({}, () => {
      const held = file(ino, fh); files.delete(fh); held.inode.handles--; retire(held.inode);
    }); },
    readlink(ino, options = {}) { return run(options, () => {
      const node = inode(ino).node;
      if (!node.isSymlink()) fail("EINVAL");
      return encoder.encode(node.symlink);
    }); },
    opendir(ino, options = {}) { return run(options, () => {
      const link = directory(ino, 4), held = inode(ino), dh = Object.freeze({}) as FuseDirectoryHandle;
      directories.set(dh, { inode: held, cursor: link.children.entries(), offset: 0n }); held.handles++;
      return dh;
    }); },
    readdir(ino, dh, offset, maximum, options = {}) { return run(options, () => {
      const held = directories.get(dh);
      if (!held || held.inode.token !== ino) fail("EBADF");
      if (typeof offset !== "bigint" || offset < 0n || offset > 0xffffffffffffffffn || !Number.isSafeInteger(maximum) || maximum < 0) fail("EINVAL");
      const entries: { name: Uint8Array; type: FuseStat["type"]; nextOffset: bigint }[] = [];
      if (!maximum) return { entries, eof: false };
      if (offset !== held.offset) { held.cursor = held.inode.directory!.children.entries(); held.offset = 0n; }
      while (entries.length < maximum) {
        const next = held.cursor.next();
        if (next.done) return { entries, eof: true };
        const [name, link] = next.value;
        if (!link || name === "." || name === "..") continue;
        held.offset++;
        if (held.offset <= offset) continue;
        const bytes = encoder.encode(name);
        if (component(bytes) !== name) fail("EIO");
        entries.push({ name: bytes, type: type(link.node), nextOffset: held.offset });
      }
      return { entries, eof: false };
    }); },
    releasedir(ino, dh) { return run({}, () => {
      const held = directories.get(dh);
      if (!held || held.inode.token !== ino) fail("EBADF");
      directories.delete(dh); held.inode.handles--; retire(held.inode);
    }); },
    create(ino, bytes, options) { return run(options, () => {
      mutation(options);
      if (options.ownCleanup || options.synchronization !== undefined) fail("ENOTSUP");
      if (options.writeOperation !== undefined && options.writeOperation !== "write") fail("ENOTSUP");
      if (!["w", "wx", "a", "ax"].includes(options.flag)) fail("EINVAL");
      const access = options.access ?? "write";
      if (!["read", "write", "readwrite"].includes(access)) fail("EINVAL");
      const name = component(bytes), directory = parent(ino), creationMode = mode(options.mode ?? 0o666);
      let link = directory.children.get(name);
      if (link && (options.flag === "wx" || options.flag === "ax")) fail("EEXIST");
      if (link && !link.node.isFile()) fail(link.node.isSymlink() ? "ELOOP" : "EISDIR");
      const creation = !link ? "created" : options.flag === "w" ? "truncated" : "opened";
      if (link) {
        permissions(link.node, (access === "read" ? 4 : access === "write" ? 2 : 6) | (options.flag === "w" ? 2 : 0));
        if (options.flag === "w") link.node.truncate(0);
      } else link = storage.createLink(directory, name, false, creationMode);
      const result = entry(link), held = inode(result.ino);
      // The initial handle retains its admitted access even when creation mode
      // intentionally prevents subsequent opens.
      const fh = Object.freeze({}) as FuseFileHandle;
      files.set(fh, { inode: held, access }); held.handles++;
      return { ...result, fh, creation };
    }); },
    mkdir(ino, bytes, requestedMode, options = {}) { return run(options, () => {
      mutation(options);
      if (options.ownCleanup || options.restoreMode !== undefined || options.materialize) fail("ENOTSUP");
      const name = component(bytes), directory = parent(ino), creationMode = mode(requestedMode ?? 0o777);
      if (directory.children.has(name)) fail("EEXIST");
      return entry(storage.createLink(directory, name, true, creationMode));
    }); },
    unlink(ino, bytes, options = {}) { return run(options, () => remove(ino, bytes, false, options)); },
    rmdir(ino, bytes, options = {}) { return run(options, () => remove(ino, bytes, true, options)); },
  };
  return core;
}
