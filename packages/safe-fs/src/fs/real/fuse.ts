import { getSystemErrorName } from "node:util";
import { FsError, isErrnoCode, isFsError } from "../../contracts/errors.js";
import { finishCleanup } from "../../contracts/cleanup.js";
import type { FuseFileSystem, FuseInode, FuseFileHandle, FuseDirectoryHandle, FuseDirectoryPage } from "../../contracts/fuse.js";
import type { FsOptions } from "../../contracts/filesystem.js";
import { fileOffset, encodeFileTimestamp, type ExactFileStat } from "../../contracts/object.js";
import type { NativeRealBinding, NativeRealResult, NativeRealStat } from "../../native/loader.js";
import { loadNativeSeekBinding } from "../../node/native-seek.js";

interface Inode {
  readonly token: FuseInode;
  readonly fd: number;
  readonly identity: string;
  readonly linkTarget?: Uint8Array;
  references: number;
  opens: number;
  readonly pending: Set<Promise<void>>;
  closing?: Promise<void>;
}
interface Handle {
  readonly token: FuseFileHandle;
  readonly fd: number;
  readonly node: Inode;
  readonly access: "read" | "write" | "readwrite";
  readonly pending: Set<Promise<void>>;
  closing?: Promise<void>;
}

interface DirectoryHandle {
  readonly token: FuseDirectoryHandle;
  readonly fd: number;
  readonly node: Inode;
  readonly pending: Set<Promise<void>>;
  queue: Promise<void>;
  closing?: Promise<void>;
}
const fileTypes: Readonly<Record<number, ExactFileStat["type"]>> = {
  0o100000: "file", 0o040000: "directory", 0o120000: "symlink", 0o020000: "character", 0o010000: "fifo", 0o140000: "socket",
};

function success(result: NativeRealResult): NativeRealResult {
  if (!result || !Number.isInteger(result.errno) || result.errno < 0 || result.errno > 2147483647) throw new FsError("EIO");
  if (result.errno) {
    const code = getSystemErrorName(-result.errno);
    throw new FsError(isErrnoCode(code) ? code : "EIO");
  }
  return result;
}
function descriptor(result: NativeRealResult): number {
  if (!Number.isInteger(result.fd) || result.fd! < 0 || result.fd! > 2147483647) throw new FsError("EIO");
  return result.fd!;
}
function snapshot(stat: NativeRealStat | undefined): ExactFileStat {
  if (!stat || typeof stat.dev !== "bigint" || typeof stat.ino !== "bigint" || stat.dev < 0n || stat.ino < 0n
    || typeof stat.size !== "bigint" || stat.size < 0n || typeof stat.nlink !== "bigint" || stat.nlink < 0n
    || typeof stat.blocks !== "bigint" || stat.blocks < 0n
    || ![stat.mode, stat.uid, stat.gid].every(value => Number.isInteger(value) && value >= 0)
    || ![stat.atimeSec, stat.mtimeSec, stat.ctimeSec].every(value => typeof value === "bigint")
    || ![stat.atimeNsec, stat.mtimeNsec, stat.ctimeNsec].every(value => Number.isInteger(value) && value >= 0 && value < 1e9)) throw new FsError("EIO");
  const type = fileTypes[stat.mode & 0o170000];
  if (!type) throw new FsError("ENOTSUP");
  return { type, size: stat.size, allocatedBytes: stat.blocks * 512n, mode: stat.mode,
    uid: stat.uid, gid: stat.gid, nlink: stat.nlink,
    atimeNs: stat.atimeSec * 1_000_000_000n + BigInt(stat.atimeNsec),
    mtimeNs: stat.mtimeSec * 1_000_000_000n + BigInt(stat.mtimeNsec),
    ctimeNs: stat.ctimeSec * 1_000_000_000n + BigInt(stat.ctimeNsec) };
}

function directoryPage(result: NativeRealResult, maximum: number): FuseDirectoryPage {
  if (!Array.isArray(result.entries) || result.entries.length > maximum || typeof result.eof !== "boolean"
    || (maximum === 0 ? result.eof : !result.entries.length && !result.eof)) throw new FsError("EIO");
  const entries = result.entries.map(entry => {
    if (!(entry.name instanceof Uint8Array) || typeof entry.nextOffset !== "bigint"
      || entry.nextOffset <= 0n || entry.nextOffset >= 2n ** 64n
      || !Number.isInteger(entry.mode)) throw new FsError("EIO");
    const name = new Uint8Array(entry.name);
    if (!name.length || name.length > 4096 || name.includes(0) || name.includes(47)
      || name.length === 1 && name[0] === 46 || name.length === 2 && name[0] === 46 && name[1] === 46) throw new FsError("EIO");
    const type = fileTypes[entry.mode & 0o170000];
    if (!type) throw new FsError("ENOTSUP");
    return { name, type, nextOffset: entry.nextOffset };
  });
  return { entries, eof: result.eof };
}

/** Native retained-inode authority. The caller owns destroy(), including the
 * permanently held root. Linux uses O_PATH and procfs descriptor reopening.
 * Darwin retains readable regular files and search/readable directories; its
 * lookup can reject unreadable regular files even when metadata is visible.
 * Darwin rejects known special files, but replacement between inspection and
 * open can still cause special-file open effects; those directory races are not
 * supported as side-effect-free lookups on Darwin.
 * Darwin directory open also needs search permission to open the retained self
 * entry with an independent cursor. Its ordinal cookies replay earlier positions
 * by scanning the retained stream. Directory visibility follows native POSIX
 * behavior under mutation; pages do not promise snapshots or sorted cookies.
 * No operation reopens the inode's original namespace pathname. */
export async function openRealFuseFileSystem(rootPath: string, options: FsOptions = {}): Promise<FuseFileSystem> {
  const signal = options.signal;
  signal?.throwIfAborted();
  if (typeof rootPath !== "string" || !rootPath.startsWith("/") || rootPath.includes("\0")) throw new FsError("EINVAL");
  const path = new TextEncoder().encode(rootPath);
  if (path.length > 4096) throw new FsError("ENAMETOOLONG");
  const binding = await loadNativeSeekBinding(signal) as unknown as NativeRealBinding;
  const methods = ["realRoot", "realLookup", "realGetattr", "realAccess", "realOpen", "realRead", "realReadlink", "realClose", "realOpendir", "realReaddir", "realReleasedir"] as const;
  for (const method of methods) if (typeof binding[method] !== "function") throw new FsError("ENOTSUP");
  const closeFd = async (fd: number): Promise<void> => { success(await binding.realClose(fd)); };
  const closeDirectory = async (fd: number): Promise<void> => { success(await binding.realReleasedir(fd)); };
  signal?.throwIfAborted();
  const acquired = success(await binding.realRoot(path));
  const rootFd = descriptor(acquired);
  try { signal?.throwIfAborted(); snapshot(acquired.stat); }
  catch (error) { await finishCleanup(() => closeFd(rootFd), true); throw error; }

  const nodes = new Map<FuseInode, Inode>();
  const identities = new Map<string, Inode>();
  const handles = new WeakMap<object, Handle>();
  const liveHandles = new Set<Handle>();
  const directories = new WeakMap<object, DirectoryHandle>();
  const liveDirectories = new Set<DirectoryHandle>();
  let suppressedCleanup: { error: unknown } | undefined;
  const rememberCleanup = (error: unknown): void => { suppressedCleanup ??= { error }; };
  const settleCleanup = async (action: () => unknown, failed: boolean): Promise<void> => {
    try { await action(); }
    catch (error) { if (!failed) throw error; rememberCleanup(error); }
  };
  const pending = new Set<Promise<void>>();
  let accepting = true;
  let destroying: Promise<void> | undefined;
  const allocate = (fd: number, stat: NativeRealStat, linkTarget?: Uint8Array): Inode => {
    const node: Inode = { token: {} as FuseInode, fd, identity: `${stat.dev}:${stat.ino}`,
      ...(linkTarget === undefined ? {} : { linkTarget }), references: 0, opens: 0, pending: new Set() };
    nodes.set(node.token, node);
    identities.set(node.identity, node);
    return node;
  };
  const root = allocate(rootFd, acquired.stat!);
  const check = (): void => { if (!accepting) throw new FsError("EBADF"); };
  const inode = (ino: FuseInode): Inode => {
    const node = nodes.get(ino);
    if (!node || node.closing || node !== root && !node.references && !node.opens) throw new FsError("EBADF");
    return node;
  };
  const handle = (ino: FuseInode, fh: FuseFileHandle, cleanup = false): Handle => {
    const held = typeof fh === "object" && fh !== null ? handles.get(fh) : undefined;
    if (!held || held.node.token !== ino || !cleanup && held.closing) throw new FsError("EBADF");
    return held;
  };
  const directoryHandle = (ino: FuseInode, dh: FuseDirectoryHandle, cleanup = false): DirectoryHandle => {
    const held = typeof dh === "object" && dh !== null ? directories.get(dh) : undefined;
    if (!held || held.node.token !== ino || !cleanup && held.closing) throw new FsError("EBADF");
    return held;
  };
  const retire = (node: Inode, force = false): Promise<void> => {
    if (node.closing) return node.closing;
    if (!force && (node === root || node.references || node.opens || node.pending.size)) return Promise.resolve();
    nodes.delete(node.token);
    identities.delete(node.identity);
    return node.closing = closeFd(node.fd);
  };
  const release = (held: Handle, internal = false): Promise<void> => held.closing ??= (async () => {
    await Promise.allSettled([...held.pending]);
    let failed = false;
    try { await closeFd(held.fd); }
    catch (error) { failed = true; if (internal) rememberCleanup(error); throw error; }
    finally {
      liveHandles.delete(held);
      held.node.opens--;
      await settleCleanup(() => retire(held.node), failed);
    }
  })();
  const releaseDirectory = (held: DirectoryHandle, internal = false): Promise<void> => held.closing ??= (async () => {
    await Promise.allSettled([...held.pending]);
    let failed = false;
    try { await closeDirectory(held.fd); }
    catch (error) { failed = true; if (internal) rememberCleanup(error); throw error; }
    finally {
      liveDirectories.delete(held);
      held.node.opens--;
      await settleCleanup(() => retire(held.node), failed);
    }
  })();
  const forget = async (node: Inode, count: number, drain = true): Promise<void> => {
    if (!Number.isSafeInteger(count) || count < 0 || count > node.references) throw new FsError("EINVAL");
    node.references -= count;
    // Internal acquisition cleanup can form cycles across pending lookups. Each
    // run finally retires its node once the pending hold is gone; only a caller's
    // explicit forget waits for other admitted operations.
    if (drain) await Promise.allSettled([...node.pending]);
    await retire(node);
  };
  const run = async <Value>(node: Inode, controls: FsOptions, action: () => Promise<Value>,
    cleanup?: (value: Value) => Promise<void>, held?: Handle | DirectoryHandle, preserveReceipt = false): Promise<Value> => {
    const signal = controls.signal;
    check();
    signal?.throwIfAborted();
    let finish!: () => void;
    const admitted = new Promise<void>(resolve => { finish = resolve; });
    pending.add(admitted);
    node.pending.add(admitted);
    held?.pending.add(admitted);
    let failed = false;
    try {
      const value = await action();
      if (signal?.aborted && !preserveReceipt) {
        if (cleanup) await settleCleanup(() => cleanup(value), true);
        signal.throwIfAborted();
      }
      return value;
    } catch (error) { failed = true; signal?.throwIfAborted(); throw error; }
    finally {
      node.pending.delete(admitted);
      held?.pending.delete(admitted);
      try { await settleCleanup(() => retire(node), failed); }
      finally { pending.delete(admitted); finish(); }
    }
  };
  const cleanup = async (action: () => Promise<void>): Promise<void> => {
    check();
    let finish!: () => void;
    const admitted = new Promise<void>(resolve => { finish = resolve; });
    pending.add(admitted);
    try { await action(); }
    finally { pending.delete(admitted); finish(); }
  };
  const acquire = async (found: NativeRealResult, controls: FsOptions) => {
        const fd = descriptor(found);
        let owned = true;
        try {
          const attr = snapshot(found.stat);
          if (found.bytes !== undefined && !(found.bytes instanceof Uint8Array)) throw new FsError("EIO");
          const linkTarget = found.bytes === undefined ? undefined : new Uint8Array(found.bytes);
          if (linkTarget !== undefined && (attr.type !== "symlink"
            || !linkTarget.length || linkTarget.length > 65536 || linkTarget.includes(0))) throw new FsError("EIO");
          const key = `${found.stat!.dev}:${found.stat!.ino}`;
          const existing = identities.get(key);
          if (existing?.references === Number.MAX_SAFE_INTEGER) throw new FsError("EFBIG");
          const node = existing ?? allocate(fd, found.stat!, linkTarget);
          node.references++;
          owned = false;
          if (existing) {
            try { await closeFd(fd); }
            catch (error) {
              if (controls.signal?.aborted) rememberCleanup(error);
              await settleCleanup(() => forget(node, 1, false), true); throw error;
            }
          }
          return { ino: node.token, attr };
        } catch (error) { if (owned) await settleCleanup(() => closeFd(fd), true); throw error; }
  };
  const component = (input: Uint8Array): Uint8Array => {
    if (!(input instanceof Uint8Array)) throw new FsError("EINVAL");
    const name = new Uint8Array(input);
    if (!name.length || name.includes(0) || name.includes(47)
      || name.length === 1 && name[0] === 46 || name.length === 2 && name[0] === 46 && name[1] === 46) throw new FsError("EINVAL");
    if (name.length > 4096) throw new FsError("ENAMETOOLONG");
    return name;
  };
  const core: FuseFileSystem = {
    root: root.token,
    async lookup(parent, input, controls = {}) {
      check();
      controls.signal?.throwIfAborted();
      if (!(input instanceof Uint8Array)) throw new FsError("EINVAL");
      const name = new Uint8Array(input);
      if (!name.length || name.includes(0) || name.includes(47)
        || name.length === 1 && name[0] === 46 || name.length === 2 && name[0] === 46 && name[1] === 46) throw new FsError("EINVAL");
      if (name.length > 4096) throw new FsError("ENAMETOOLONG");
      const directory = inode(parent);
      return run(directory, controls, async () => {
        const found = success(await binding.realLookup(directory.fd, name));
        return acquire(found, controls);
      }, entry => forget(inode(entry.ino), 1, false));
    },
    async create(parent, input, options) {
      check();
      const controls = { ...options }, name = component(input), directory = inode(parent);
      const { flag, access = "write", mode = 0o666 } = controls;
      if (!["w", "wx", "a", "ax"].includes(flag) || !["read", "write", "readwrite"].includes(access)
        || !Number.isInteger(mode) || mode < 0 || mode > 0o7777) throw new FsError("EINVAL");
      return run(directory, controls, async () => {
        let fd: number | undefined;
        let entry: Awaited<ReturnType<typeof acquire>> | undefined;
        let creation: "created" | "opened" | "truncated" = "created";
        try {
          let created: NativeRealResult | undefined;
          try { created = success(await binding.realCreate(directory.fd, name, mode, access === "read" ? 0 : access === "write" ? 1 : 2)); }
          catch (error) { if (!isFsError(error, "EEXIST") || flag === "wx" || flag === "ax") throw error; }
          if (created) {
            fd = descriptor(created);
            entry = await acquire(success(await binding.realRetain(fd)), controls);
          } else {
            entry = await acquire(success(await binding.realLookup(directory.fd, name)), controls);
            const node = inode(entry.ino);
            if (entry.attr.type !== "file") throw new FsError(entry.attr.type === "symlink" ? "ELOOP" : "EISDIR");
            fd = descriptor(success(await binding.realOpen(node.fd, access === "read" ? 0 : access === "write" ? 1 : 2)));
            creation = flag === "w" ? "truncated" : "opened";
            if (flag === "w") {
              const writable = access === "read" ? descriptor(success(await binding.realOpen(node.fd, 1))) : fd;
              let failed = false;
              try { entry = { ...entry, attr: snapshot(success(await binding.realSetattr(writable, { size: 0n })).stat) }; }
              catch (error) { failed = true; throw error; }
              finally { if (writable !== fd) await settleCleanup(() => closeFd(writable), failed); }
            }
          }
          const node = inode(entry.ino);
          const held: Handle = { token: {} as FuseFileHandle, fd, node, access, pending: new Set() };
          handles.set(held.token, held); liveHandles.add(held); node.opens++;
          fd = undefined;
          return { ...entry, fh: held.token, creation };
        } catch (error) {
          if (fd !== undefined) await settleCleanup(() => closeFd(fd!), true);
          if (entry) await settleCleanup(() => forget(inode(entry!.ino), 1, false), true);
          throw error;
        }
      }, undefined, undefined, true);
    },
    async mkdir(parent, input, mode, controls = {}) {
      check();
      const directory = inode(parent), name = component(input);
      if (!Number.isInteger(mode) || mode < 0 || mode > 0o7777) throw new FsError("EINVAL");
      return run(directory, controls, async () => acquire(success(await binding.realMkdir(directory.fd, name, mode)), controls),
        entry => forget(inode(entry.ino), 1, false));
    },
    async unlink(parent, input, controls = {}) {
      check();
      const directory = inode(parent), name = component(input);
      await run(directory, controls, async () => { success(await binding.realUnlink(directory.fd, name, 0)); }, undefined, undefined, true);
    },
    async rmdir(parent, input, controls = {}) {
      check();
      const directory = inode(parent), name = component(input);
      await run(directory, controls, async () => { success(await binding.realUnlink(directory.fd, name, 1)); }, undefined, undefined, true);
    },
    async rename(parent, input, destination, newInput, controls = {}) {
      check();
      const origin = inode(parent), target = inode(destination), name = component(input), newName = component(newInput);
      if (controls.noReplace !== undefined && typeof controls.noReplace !== "boolean") throw new FsError("EINVAL");
      const noReplace = controls.noReplace === true;
      await run(origin, controls, () => run(target, controls, async () => {
        success(await binding.realRename(origin.fd, name, target.fd, newName, noReplace ? 1 : 0));
      }, undefined, undefined, true), undefined, undefined, true);
    },
    async link(ino, parent, input, controls = {}) {
      check();
      const node = inode(ino), directory = inode(parent), name = component(input);
      return run(node, controls, () => run(directory, controls, async () => {
        success(await binding.realLink(node.fd, directory.fd, name));
        const attr = snapshot(success(await binding.realGetattr(node.fd)).stat);
        node.references++;
        return { ino: node.token, attr };
      }, entry => forget(inode(entry.ino), 1, false)), entry => forget(inode(entry.ino), 1, false));
    },
    async symlink(parent, input, target, controls = {}) {
      check();
      const directory = inode(parent), name = component(input);
      if (!(target instanceof Uint8Array) || !target.length || target.includes(0)) throw new FsError("EINVAL");
      if (target.length > 65536) throw new FsError("ENAMETOOLONG");
      const owned = new Uint8Array(target);
      return run(directory, controls, async () => acquire(success(await binding.realSymlink(directory.fd, name, owned)), controls),
        entry => forget(inode(entry.ino), 1, false));
    },
    async forget(ino, count) { await cleanup(() => forget(inode(ino), count)); },
    async getattr(ino, fh, controls = {}) {
      check();
      const held = fh === undefined ? undefined : handle(ino, fh);
      const node = held?.node ?? inode(ino);
      return run(node, controls, async () => snapshot(success(await binding.realGetattr(held?.fd ?? node.fd)).stat), undefined, held);
    },
    async access(ino, mask, controls = {}) {
      check();
      if (!Number.isInteger(mask) || mask < 0 || mask > 7) throw new FsError("EINVAL");
      const node = inode(ino);
      await run(node, controls, async () => { success(await binding.realAccess(node.fd, mask)); });
    },
    async open(ino, controls = {}) {
      check();
      if (controls.access !== undefined && !["read", "write", "readwrite"].includes(controls.access)) throw new FsError("EINVAL");
      const access = controls.access ?? "read";
      if (controls.special !== undefined) throw new FsError("ENOTSUP");
      const node = inode(ino);
      return run(node, controls, async () => {
        const opened = success(await binding.realOpen(node.fd, access === "read" ? 0 : access === "write" ? 1 : 2));
        const fd = descriptor(opened);
        const held: Handle = { token: {} as FuseFileHandle, fd, node, access, pending: new Set() };
        handles.set(held.token, held);
        liveHandles.add(held);
        node.opens++;
        return held.token;
      }, fh => release(handle(ino, fh), true));
    },
    async read(ino, fh, offset, size, controls = {}) {
      check();
      const held = handle(ino, fh);
      if (held.access === "write") throw new FsError("EBADF");
      if (typeof offset !== "bigint" || !Number.isSafeInteger(size) || size < 0) throw new FsError("EINVAL");
      fileOffset(offset);
      return run(held.node, controls, async () => {
        const result = success(await binding.realRead(held.fd, offset, Math.min(size, 65536)));
        if (!(result.bytes instanceof Uint8Array) || result.bytes.length > Math.min(size, 65536)) throw new FsError("EIO");
        return new Uint8Array(result.bytes);
      }, undefined, held);
    },
    async write(ino, fh, offset, bytes, controls = {}) {
      check();
      const held = handle(ino, fh);
      if (held.access === "read") throw new FsError("EBADF");
      if (!(bytes instanceof Uint8Array)) throw new FsError("EINVAL");
      if (typeof offset !== "bigint") throw new FsError("EINVAL");
      fileOffset(offset);
      const owned = new Uint8Array(bytes.subarray(0, 65536));
      return run(held.node, controls, async () => {
        const result = success(await binding.realWrite(held.fd, offset, owned));
        if (!Number.isSafeInteger(result.count) || result.count! < 0 || result.count! > owned.length) throw new FsError("EIO");
        return result.count!;
      }, undefined, held, true);
    },
    async append(ino, fh, bytes, controls = {}) {
      check();
      const held = handle(ino, fh);
      if (held.access === "read") throw new FsError("EBADF");
      if (!(bytes instanceof Uint8Array)) throw new FsError("EINVAL");
      const owned = new Uint8Array(bytes.subarray(0, 65536));
      return run(held.node, controls, async () => {
        const result = success(await binding.realAppend(held.fd, owned));
        if (!Number.isSafeInteger(result.count) || result.count! < 0 || result.count! > owned.length) throw new FsError("EIO");
        return result.count!;
      }, undefined, held, true);
    },
    async setattr(ino, changes, fh, controls = {}) {
      check();
      const held = fh === undefined ? undefined : handle(ino, fh);
      const node = held?.node ?? inode(ino);
      if (!changes || typeof changes !== "object") throw new FsError("EINVAL");
      const copied = { ...changes };
      for (const [key, value] of Object.entries(copied)) {
        if (key === "size") {
          if (typeof value !== "bigint") throw new FsError("EINVAL");
          fileOffset(value);
          if (held?.access === "read") throw new FsError("EBADF");
        } else if (key === "atimeNs" || key === "mtimeNs") encodeFileTimestamp(value as bigint);
        else if (key === "mode" || key === "uid" || key === "gid") {
          if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > (key === "mode" ? 0o7777 : 4294967294)) throw new FsError("EINVAL");
        } else throw new FsError("ENOTSUP");
      }
      return run(node, controls, async () => {
        const opened = !held && copied.size !== undefined;
        const fd = held?.fd ?? (opened ? descriptor(success(await binding.realOpen(node.fd, 1))) : node.fd);
        let failed = false;
        try { return snapshot(success(await binding.realSetattr(fd, copied)).stat); }
        catch (error) { failed = true; throw error; }
        finally { if (opened) await settleCleanup(() => closeFd(fd), failed); }
      }, undefined, held, true);
    },
    async flush(ino, fh, controls = {}) {
      check();
      const held = handle(ino, fh);
      await run(held.node, controls, async () => { await Promise.allSettled([...held.pending]); });
    },
    async fsync(ino, fh, dataOnly, controls = {}) {
      check();
      const held = handle(ino, fh);
      if (typeof dataOnly !== "boolean") throw new FsError("EINVAL");
      const admitted = [...held.pending];
      await run(held.node, controls, async () => {
        await Promise.allSettled(admitted);
        success(await binding.realFsync(held.fd, dataOnly ? 1 : 0));
      }, undefined, held, true);
    },
    async release(ino, fh) { await cleanup(() => release(handle(ino, fh, true))); },
    async readlink(ino, controls = {}) {
      check();
      const node = inode(ino);
      return run(node, controls, async () => {
        if (node.linkTarget) {
          // Darwin cannot read an unlinked symlink, but its immutable target was
          // captured from this vnode before lookup succeeded. Recheck authority.
          success(await binding.realAccess(node.fd, 4));
          return new Uint8Array(node.linkTarget);
        }
        const result = success(await binding.realReadlink(node.fd));
        if (!(result.bytes instanceof Uint8Array) || !result.bytes.length || result.bytes.includes(0)) throw new FsError("EIO");
        return new Uint8Array(result.bytes);
      });
    },
    async opendir(ino, controls = {}) {
      check();
      const node = inode(ino);
      return run(node, controls, async () => {
        const opened = success(await binding.realOpendir(node.fd));
        const fd = descriptor(opened);
        const held: DirectoryHandle = { token: {} as FuseDirectoryHandle, fd, node,
          pending: new Set(), queue: Promise.resolve() };
        directories.set(held.token, held);
        liveDirectories.add(held);
        node.opens++;
        return held.token;
      }, dh => releaseDirectory(directoryHandle(ino, dh), true));
    },
    async readdir(ino, dh, offset, maxEntries, controls = {}) {
      check();
      const held = directoryHandle(ino, dh);
      if (typeof offset !== "bigint" || offset < 0n || offset >= 2n ** 64n
        || !Number.isSafeInteger(maxEntries) || maxEntries < 0) throw new FsError("EINVAL");
      const maximum = Math.min(maxEntries, 256);
      return run(held.node, controls, async () => {
        const previous = held.queue;
        let resume!: () => void;
        held.queue = new Promise<void>(resolve => { resume = resolve; });
        try {
          await previous;
          controls.signal?.throwIfAborted();
          return directoryPage(success(await binding.realReaddir(held.fd, offset, maximum)), maximum);
        } finally { resume(); }
      }, undefined, held);
    },
    async releasedir(ino, dh) { await cleanup(() => releaseDirectory(directoryHandle(ino, dh, true))); },
    destroy() {
      accepting = false;
      return destroying ??= (async () => {
        await Promise.allSettled([...pending]);
        const failures: unknown[] = suppressedCleanup ? [suppressedCleanup.error] : [];
        for (const held of [...liveHandles]) {
          try { await release(held); } catch (error) { failures.push(error); }
        }
        for (const held of [...liveDirectories]) {
          try { await releaseDirectory(held); } catch (error) { failures.push(error); }
        }
        for (const node of [...nodes.values()]) {
          try { await retire(node, true); } catch (error) { failures.push(error); }
        }
        if (failures.length) throw failures[0];
      })();
    },
  };
  if (process.platform === "darwin") {
    delete core.create;
    delete core.write;
    delete core.append;
    delete core.link;
  }
  return core;
}
