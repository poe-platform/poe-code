import { registerFuseIdentity } from "../fuse-identity.js";
import { getSystemErrorName } from "node:util";
import { FsError, isErrnoCode, isFsError } from "../../contracts/errors.js";
import { finishCleanup } from "../../contracts/cleanup.js";
import type { FuseFileSystem, FuseInode, FuseFileHandle, FuseDirectoryHandle, FuseDirectoryPage, FuseStat, FuseMutationOptions, FuseRevision, FuseModeRestore } from "../../contracts/fuse.js";
import { fuseCommitGuard } from "../fuse-atomic.js";
import type { FsOptions } from "../../contracts/filesystem.js";
import { BytePath, fileOffset, encodeFileTimestamp, type ExactFileStat } from "../../contracts/object.js";
import type { NativeRealBinding, NativeRealResult, NativeRealStat, NativeSeekBinding } from "../../native/loader.js";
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
  revision?: FuseRevision;
  revisionStat?: FuseStat;
}
interface Handle {
  readonly token: FuseFileHandle;
  readonly fd: number;
  readonly node: Inode;
  readonly access: "read" | "write" | "readwrite";
  readonly pending: Set<Promise<void>>;
  appendQueue: Promise<void>;
  noCache?: boolean;
  adviceStart?: bigint;
  adviceEnd?: bigint;
  adviceFailure?: { reason: unknown };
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
const identityDomain = Object.freeze({});
function nativeSnapshot(stat: NativeRealStat | undefined): FuseStat {
  if (!stat || typeof stat.dev !== "bigint" || typeof stat.ino !== "bigint" || stat.dev < 0n || stat.ino < 0n
    || typeof stat.size !== "bigint" || stat.size < 0n || typeof stat.nlink !== "bigint" || stat.nlink < 0n
    || typeof stat.blocks !== "bigint" || stat.blocks < 0n
    || ![stat.mode, stat.uid, stat.gid].every(value => Number.isInteger(value) && value >= 0)
    || ![stat.atimeSec, stat.mtimeSec, stat.ctimeSec].every(value => typeof value === "bigint")
    || ![stat.atimeNsec, stat.mtimeNsec, stat.ctimeNsec].every(value => Number.isInteger(value) && value >= 0 && value < 1e9)
    || stat.ioBlockSize !== undefined && (typeof stat.ioBlockSize !== "bigint" || stat.ioBlockSize <= 0n)
    || [stat.rdevMajor, stat.rdevMinor].some(value => value !== undefined && (typeof value !== "bigint" || value < 0n))
    || (stat.birthtimeSec !== undefined || stat.birthtimeNsec !== undefined)
      && (typeof stat.birthtimeSec !== "bigint" || !Number.isInteger(stat.birthtimeNsec) || stat.birthtimeNsec! < 0 || stat.birthtimeNsec! >= 1e9)) throw new FsError("EIO");
  if (stat.ino === 0n) throw new FsError("ENOTSUP", { message: "native filesystem requires a non-placeholder inode identity" });
  const type = fileTypes[stat.mode & 0o170000];
  if (!type) throw new FsError("ENOTSUP");
  return { type, size: stat.size, allocatedBytes: stat.blocks * 512n, mode: stat.mode,
    identityDomain, permissions: true, dev: stat.dev, ino: stat.ino,
    conditionalRemoval: false, treeRemoval: false, treeCleanup: false,
    atomicPublication: false, preserveIdentityPublication: false,
    ...(stat.ioBlockSize === undefined ? {} : { ioBlockSize: stat.ioBlockSize, preferredIoBlockSize: stat.ioBlockSize }),
    ...(stat.rdevMajor === undefined ? {} : { rdevMajor: stat.rdevMajor }),
    ...(stat.rdevMinor === undefined ? {} : { rdevMinor: stat.rdevMinor }),
    ...(stat.birthtimeSec === undefined ? {} : { birthtimeNs: stat.birthtimeSec * 1_000_000_000n + BigInt(stat.birthtimeNsec!) }),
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
 * permanently held root. Revisions track this session's committed writes and
 * observed native metadata changes. Native writers can evade observation when
 * timestamps collide; receipts are not OS-wide content versions. Guarded getattr
 * rejects unchanged observations with ENOTSUP rather than certifying equality.
 * Linux uses O_PATH and procfs descriptor reopening.
 * Darwin retains regular files with the read/write rights admitted at lookup
 * and search/readable directories. Later opens recheck current effective access
 * but cannot acquire rights absent from the retained description. Its lookup
 * can reject files with neither read nor write access when metadata is visible.
 * Darwin rejects known special files, but replacement between inspection and
 * open can still cause special-file open effects; those directory races are not
 * supported as side-effect-free lookups on Darwin.
 * Darwin directory open also needs search permission to open the retained self
 * entry with an independent cursor. Its ordinal cookies replay earlier positions
 * by scanning the retained stream. Directory visibility follows native POSIX
 * behavior under mutation; pages do not promise snapshots or sorted cookies.
 * No operation reopens the inode's original namespace pathname. Native stat
 * metadata can collide across content changes, including foreign writes, so
 * matching revisions cannot certify an exact guarded getattr observation. */
export async function openRealFuseFileSystem(rootPath: string, options: FsOptions = {}): Promise<FuseFileSystem> {
  const signal = options.signal;
  signal?.throwIfAborted();
  if (typeof rootPath !== "string" || !rootPath.startsWith("/") || rootPath.includes("\0")) throw new FsError("EINVAL");
  const path = new TextEncoder().encode(rootPath);
  if (path.length > 4096) throw new FsError("ENAMETOOLONG");
  const binding = await loadNativeSeekBinding(signal) as unknown as NativeRealBinding & NativeSeekBinding;
  const methods = ["realRoot", "realLookup", "realGetattr", "realAccess", "realOpen", "realRead", "realReadlink", "realClose", "realOpendir", "realReaddir", "realReleasedir"] as const;
  for (const method of methods) if (typeof binding[method] !== "function") throw new FsError("ENOTSUP");
  const closeFd = async (fd: number): Promise<void> => { success(await binding.realClose(fd)); };
  const closeDirectory = async (fd: number): Promise<void> => { success(await binding.realReleasedir(fd)); };
  signal?.throwIfAborted();
  const acquired = success(await binding.realRoot(path));
  const rootFd = descriptor(acquired);
  try { signal?.throwIfAborted(); nativeSnapshot(acquired.stat); }
  catch (error) { await finishCleanup(() => closeFd(rootFd), true); throw error; }

  const nodes = new Map<FuseInode, Inode>();
  const identities = new Map<string, Inode>();
  const sameRevision = (left: FuseStat, right: FuseStat) =>
    (["dev", "ino", "type", "size", "nlink", "mode", "uid", "gid", "mtimeNs", "ctimeNs"] as const).every(key => left[key] === right[key]);
  const snapshot = (stat: NativeRealStat | undefined): FuseStat => {
    const attr = nativeSnapshot(stat);
    const node = identities.get(`${attr.dev}:${attr.ino}`);
    const revision = node?.revisionStat && sameRevision(node.revisionStat, attr) ? node.revision! : {} as FuseRevision;
    if (node) { node.revision = revision; node.revisionStat = attr; }
    return { ...attr, revision, ...(attr.type !== "directory" || process.platform !== "linux" || !binding.realCreateAnonymous ? { anonymousFiles: false } : {}) };
  };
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
  const modeRestores = new Set<FuseModeRestore>();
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
  const advise = async (held: Handle, offset: bigint, length: number): Promise<void> => {
    if (!length) return;
    const end = offset + BigInt(length);
    if (held.adviceStart === undefined || offset < held.adviceStart) held.adviceStart = offset;
    if (held.adviceEnd === undefined || end > held.adviceEnd) held.adviceEnd = end;
    try { success(await binding.realAdvise(held.fd, offset, BigInt(length))); }
    catch (reason) { held.adviceFailure ??= { reason }; }
  };
  const release = (held: Handle, internal = false): Promise<void> => held.closing ??= (async () => {
    await Promise.allSettled([...held.pending]);
    let failed = false;
    try {
      try {
        if (held.noCache) success(await binding.realAdvise(held.fd, held.adviceStart ?? 0n, (held.adviceEnd ?? 0n) - (held.adviceStart ?? 0n)));
        if (held.adviceFailure) throw held.adviceFailure.reason;
      } finally { await closeFd(held.fd); }
    }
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
  const run = async <Value>(node: Inode, controls: FuseMutationOptions, action: () => Promise<Value>,
    cleanup?: (value: Value) => Promise<void>, held?: Handle | DirectoryHandle, preserveReceipt = false): Promise<Value> => {
    const signal = controls.signal;
    check();
    signal?.throwIfAborted();
    if (controls.ancestors !== undefined && !Array.isArray(controls.ancestors)) throw new FsError("EINVAL");
    if (controls.entries !== undefined && !Array.isArray(controls.entries)) throw new FsError("EINVAL");
    if (controls.ancestors?.length || controls.entries?.length
      || (controls as FuseMutationOptions & { [fuseCommitGuard]?: () => void })[fuseCommitGuard]) throw new FsError("ENOTSUP");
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
          if (!existing) { node.revision = attr.revision!; node.revisionStat = attr; }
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
        if (options.synchronization !== undefined && options.synchronization !== "data" && options.synchronization !== "all") throw new FsError("EINVAL");
      check();
      if (options.ownCleanup || options.expected !== undefined) throw new FsError("ENOTSUP");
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
          const held: Handle = { token: {} as FuseFileHandle, fd, node, access, pending: new Set(), appendQueue: Promise.resolve() };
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
    async createAnonymous(parent, mode, controls = {}) {
      check();
      const directory = inode(parent);
      if (!Number.isInteger(mode) || mode < 0 || mode > 0o7777) throw new FsError("EINVAL");
      if (!binding.realCreateAnonymous) throw new FsError("ENOTSUP");
      return run(directory, controls, async () => {
        let fd: number | undefined;
        let entry: Awaited<ReturnType<typeof acquire>> | undefined;
        try {
          fd = descriptor(success(await binding.realCreateAnonymous(directory.fd, mode)));
          entry = await acquire(success(await binding.realRetain(fd)), controls);
          const node = inode(entry.ino);
          const held: Handle = { token: {} as FuseFileHandle, fd, node, access: "readwrite", pending: new Set(), appendQueue: Promise.resolve() };
          handles.set(held.token, held); liveHandles.add(held); node.opens++;
          fd = undefined;
          return { ...entry, fh: held.token, creation: "created" as const };
        } catch (error) {
          if (fd !== undefined) await settleCleanup(() => closeFd(fd!), true);
          if (entry) await settleCleanup(() => forget(inode(entry!.ino), 1, false), true);
          throw error;
        }
      }, undefined, undefined, true);
    },
    async mkdir(parent, input, mode = 0o777, controls = {}) {
      check();
      const directory = inode(parent), name = component(input);
      if (controls.ownCleanup) throw new FsError("ENOTSUP");
      if (controls.expected !== undefined && controls.expected !== null) throw new FsError("ENOTSUP");
      if (!Number.isInteger(mode) || mode < 0 || mode > 0o7777) throw new FsError("EINVAL");
      const restoreMode = controls.restoreMode;
      if (restoreMode !== undefined && (!Number.isInteger(restoreMode) || restoreMode < 0 || restoreMode > 0o7777)) throw new FsError("EINVAL");
      if (restoreMode !== undefined && !binding.realSetattr) throw new FsError("ENOTSUP");
      return run(directory, controls, async () => {
        const entry = await acquire(success(await binding.realMkdir(directory.fd, name, mode)), controls);
        if (restoreMode === undefined) return entry;
        const node = inode(entry.ino), originalMode = entry.attr.mode;
        node.references++;
        let restoring: Promise<void> | undefined;
        const modeRestore: FuseModeRestore = { restore: () => {
          if (restoring) return restoring;
          modeRestores.delete(modeRestore);
          restoring = Promise.resolve().then(async () => {
            let failed = false;
            try {
              await Promise.allSettled([...node.pending]);
              const current = snapshot(success(await binding.realGetattr(node.fd)).stat);
              if (current.mode !== originalMode) throw new FsError("EAGAIN");
              success(await binding.realSetattr(node.fd, { mode: restoreMode }));
            } catch (error) { failed = true; throw error; }
            finally { await settleCleanup(() => forget(node, 1, false), failed); }
          });
          pending.add(restoring);
          void restoring.then(() => pending.delete(restoring!), () => pending.delete(restoring!));
          return restoring;
        } };
        modeRestores.add(modeRestore);
        return { ...entry, modeRestore };
      }, entry => forget(inode(entry.ino), 1, false), undefined, restoreMode !== undefined);
    },
    async unlink(parent, input, controls = {}) {
      check();
      const directory = inode(parent), name = component(input);
      if (controls.expected !== undefined || controls.returnReceipt) throw new FsError("ENOTSUP");
      await run(directory, controls, async () => {
        success(await binding.realUnlink(directory.fd, name, 0));
      }, undefined, undefined, true);
    },
    async rmdir(parent, input, controls = {}) {
      check();
      const directory = inode(parent), name = component(input);
      if (controls.expected !== undefined || controls.returnReceipt) throw new FsError("ENOTSUP");
      await run(directory, controls, async () => {
        success(await binding.realUnlink(directory.fd, name, 1));
      }, undefined, undefined, true);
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
    async checkLink(sourceParent, sourceName, targetParent, targetName, controls = {}) {
      check();
      component(sourceName); component(targetName);
      const source = inode(sourceParent), target = inode(targetParent);
      return run(source, controls, () => run(target, controls, async () => {
        const from = nativeSnapshot(success(await binding.realGetattr(source.fd)).stat);
        const to = nativeSnapshot(success(await binding.realGetattr(target.fd)).stat);
        if (from.type !== "directory" || to.type !== "directory") throw new FsError("ENOTDIR");
        if (from.dev !== to.dev) throw new FsError("EXDEV");
        success(await binding.realAccess(source.fd, 1)); success(await binding.realAccess(target.fd, 3));
      }));
    },
    async link(ino, parent, input, controls = {}) {
      check();
      const node = inode(ino), directory = inode(parent), name = component(input);
      if (controls.backup || controls.expected !== undefined && controls.expected !== null) throw new FsError("ENOTSUP");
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
      return run(node, controls, async () => {
        const attr = snapshot(success(await binding.realGetattr(held?.fd ?? node.fd)).stat);
        if (controls.expected !== undefined) {
          if (controls.expected !== attr.revision) throw new FsError("EAGAIN");
          // Equal stat tuples cannot prove unchanged content, even after our own
          // successful writes. The native ABI supplies no exact change counter.
          throw new FsError("ENOTSUP", { message: "native filesystem cannot compare exact revisions" });
        }
        return attr;
      }, undefined, held);
    },
    async access(ino, mask, controls = {}) {
      if (controls.synchronization !== undefined && controls.synchronization !== "data" && controls.synchronization !== "all") throw new FsError("EINVAL");
      check();
      if (!Number.isInteger(mask) || mask < 0 || mask > 7) throw new FsError("EINVAL");
      const node = inode(ino);
      await run(node, controls, async () => { success(await binding.realAccess(node.fd, mask)); });
    },
    async open(ino, controls = {}) {
        if (controls.synchronization !== undefined && controls.synchronization !== "data" && controls.synchronization !== "all") throw new FsError("EINVAL");
      check();
      if (controls.access !== undefined && !["read", "write", "readwrite"].includes(controls.access)) throw new FsError("EINVAL");
      const access = controls.access ?? "read";
      if (controls.special !== undefined) throw new FsError("ENOTSUP");
      const node = inode(ino);
      return run(node, controls, async () => {
        const opened = success(await binding.realOpen(node.fd, access === "read" ? 0 : access === "write" ? 1 : 2));
        const fd = descriptor(opened);
        const held: Handle = { token: {} as FuseFileHandle, fd, node, access, pending: new Set(), appendQueue: Promise.resolve() };
        handles.set(held.token, held);
        liveHandles.add(held);
        node.opens++;
        return held.token;
      }, fh => release(handle(ino, fh), true));
    },
    async getpath(ino, controls = {}) {
      check();
      const node = inode(ino);
      if (!binding.realGetpath) throw new FsError("ENOTSUP");
      return run(node, controls, async () => {
        const [baseResult, pathResult] = await Promise.all([binding.realGetpath(rootFd), binding.realGetpath(node.fd)]);
        const base = success(baseResult).bytes, path = success(pathResult).bytes;
        if (!(base instanceof Uint8Array) || !(path instanceof Uint8Array) || base[0] !== 47 || path[0] !== 47) throw new FsError("EIO");
        if (base.length === 1) return new BytePath(path);
        if (path.length < base.length || !base.every((byte, index) => path[index] === byte)
          || path.length > base.length && path[base.length] !== 47) throw new FsError("ENOENT");
        return new BytePath(path.length === base.length ? Uint8Array.of(47) : path.slice(base.length));
      });
    },
    async fileInfo(ino, fh, controls = {}) {
      check();
      const held = handle(ino, fh);
      return run(held.node, controls, async () => ({ seekable: true, appendPosition: true }), undefined, held);
    },
    async seekEnd(ino, fh, controls = {}) {
      check();
      const held = handle(ino, fh);
      if (!binding.seekEnd) throw new FsError("ENOTSUP");
      const signal = controls.signal;
      return run(held.node, controls, () => {
        const seeking = held.appendQueue.then(async () => {
          signal?.throwIfAborted();
          const result = await binding.seekEnd(held.fd);
          success(result);
          if (typeof result.offset !== "bigint" || result.offset < 0n || result.offset > 0x7fffffffffffffffn) throw new FsError("EIO");
          return result.offset;
        });
        held.appendQueue = seeking.then(() => {}, () => {});
        return seeking;
      }, undefined, held);
    },
    async setIoFlags(ino, fh, flags, controls = {}) {
      check();
      const held = handle(ino, fh), selected = new Set(flags);
      let mask = 0;
      for (const flag of selected) {
        if (flag === "direct") mask |= 1;
        else if (flag === "cio") mask |= 2;
        else if (flag === "noatime") mask |= 4;
        else if (flag === "nocache") mask |= 8;
        else if (flag === "nonblock") mask |= 16;
        else if (flag !== "directory" && flag !== "nolinks") throw new FsError("EINVAL");
      }
      return run(held.node, controls, async () => {
        if (selected.has("directory") || selected.has("nolinks")) {
          const stat = snapshot(success(await binding.realGetattr(held.fd)).stat);
          if (selected.has("directory") && stat.type !== "directory") throw new FsError("ENOTDIR");
          if (selected.has("nolinks") && stat.nlink! > 1n) throw new FsError("EMLINK");
        }
        if (mask) {
          if (!binding.realSetIoFlags || selected.has("nocache") && !binding.realAdvise) throw new FsError("ENOTSUP");
          success(await binding.realSetIoFlags(held.fd, mask));
        }
        if (selected.has("nocache")) held.noCache = true;
      }, undefined, held);
    },
    async probeRead(ino, fh, controls = {}) {
      check();
      const held = handle(ino, fh);
      return run(held.node, controls, async () => "ready" as const, undefined, held);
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
        if (held.noCache) await advise(held, offset, result.bytes.length);
        // Native completion already copied into owned JS storage; preserve plain Uint8Array semantics without recopying.
        return new Uint8Array(result.bytes.buffer, result.bytes.byteOffset, result.bytes.byteLength);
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
        if (result.count! > 0) held.node.revision = {} as FuseRevision;
        if (held.noCache) await advise(held, offset, result.count!);
        return result.count!;
      }, undefined, held, true);
    },
    async append(ino, fh, bytes, controls = {}) {
      check();
      const held = handle(ino, fh);
      if (held.access === "read") throw new FsError("EBADF");
      if (!(bytes instanceof Uint8Array)) throw new FsError("EINVAL");
      const owned = new Uint8Array(bytes.subarray(0, 65536));
      const signal = controls.signal;
      return run(held.node, controls, () => {
        // The native append observes this open description's cursor. Different
        // handles may append concurrently; this handle keeps write/seek together.
        const appending = held.appendQueue.then(async () => {
          signal?.throwIfAborted();
          const result = success(await binding.realAppend(held.fd, owned));
          if (!Number.isSafeInteger(result.count) || result.count! < 0 || result.count! > owned.length
            || result.position !== undefined && (typeof result.position !== "bigint" || result.position < 0n || result.position > 0x7fffffffffffffffn)) throw new FsError("EIO");
          if (result.count! > 0) held.node.revision = {} as FuseRevision;
          if (held.noCache && result.position !== undefined) await advise(held, result.position - BigInt(result.count!), result.count!);
          return { count: result.count!, ...(result.position === undefined ? {} : { position: result.position }) };
        });
        held.appendQueue = appending.then(() => {}, () => {});
        return appending;
      }, undefined, held, true);
    },
    async setattr(ino, changes, fh, controls = {}) {
      check();
      if (controls.expected !== undefined) throw new FsError("ENOTSUP");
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
    async fsyncdir(ino, dh, dataOnly, controls = {}) {
      check();
      const held = directoryHandle(ino, dh);
      if (typeof dataOnly !== "boolean") throw new FsError("EINVAL");
      await run(held.node, controls, async () => {
        success(await binding.realFsyncdir(held.fd, dataOnly ? 1 : 0));
      }, undefined, held, true);
    },
    async releasedir(ino, dh) { await cleanup(() => releaseDirectory(directoryHandle(ino, dh, true))); },
    destroy() {
      accepting = false;
      return destroying ??= (async () => {
        await Promise.allSettled([...pending]);
        const failures: unknown[] = suppressedCleanup ? [suppressedCleanup.error] : [];
        for (const restore of modeRestores) {
          try { await restore.restore(); } catch (error) { failures.push(error); }
        }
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
  if (typeof binding.realFsyncdir !== "function") delete core.fsyncdir;
  if (process.platform === "darwin") {
    delete core.link;
  }
  registerFuseIdentity(core, ino => ({ domain: identityDomain, node: inode(ino).identity, isolated: true }));
  return core;
}
