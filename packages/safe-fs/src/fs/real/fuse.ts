import { getSystemErrorName } from "node:util";
import { randomUUID } from "node:crypto";
import { FsError, isErrnoCode, isFsError } from "../../contracts/errors.js";
import { finishCleanup } from "../../contracts/cleanup.js";
import type { FuseFileSystem, FuseInode, FuseFileHandle, FuseDirectoryHandle, FuseDirectoryPage, FuseStat, FuseMutationOptions, FuseRevision } from "../../contracts/fuse.js";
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
  const type = fileTypes[stat.mode & 0o170000];
  if (!type) throw new FsError("ENOTSUP");
  return { type, size: stat.size, allocatedBytes: stat.blocks * 512n, mode: stat.mode,
    identityDomain, permissions: true, dev: stat.dev, ino: stat.ino,
    treeRemoval: false, treeCleanup: false, anonymousFiles: type === "directory",
    atomicPublication: false, preserveIdentityPublication: false, trustedMutations: true,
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
 * permanently held root. Linux uses O_PATH and procfs descriptor reopening.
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
 * No operation reopens the inode's original namespace pathname. */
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
  const revisions = new WeakMap<FuseRevision, FuseStat>();
  const sameRevision = (left: FuseStat, right: FuseStat) =>
    (["dev", "ino", "type", "size", "nlink", "mode", "uid", "gid", "mtimeNs", "ctimeNs"] as const).every(key => left[key] === right[key]);
  const snapshot = (stat: NativeRealStat | undefined): FuseStat => {
    const attr = nativeSnapshot(stat);
    const node = identities.get(`${attr.dev}:${attr.ino}`);
    const revision = node?.revisionStat && sameRevision(node.revisionStat, attr) ? node.revision! : {} as FuseRevision;
    revisions.set(revision, attr);
    if (node) { node.revision = revision; node.revisionStat = attr; }
    return { ...attr, revision };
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
  const inspect = async (directory: Inode, name: Uint8Array): Promise<FuseStat | undefined> => {
    let found: NativeRealResult;
    try { found = success(await binding.realLookup(directory.fd, name)); }
    catch (error) { if (isFsError(error, "ENOENT")) return undefined; throw error; }
    try { return nativeSnapshot(found.stat); }
    finally { await closeFd(descriptor(found)); }
  };
  const expectEntry = async (directory: Inode, name: Uint8Array, expected: FuseRevision | null): Promise<void> => {
    const current = await inspect(directory, name);
    const prior = expected === null ? undefined : revisions.get(expected);
    if (expected === null ? current !== undefined : !prior || !current || !sameRevision(prior, current)) throw new FsError("EAGAIN");
  };
  const guards = async (controls: FuseMutationOptions): Promise<void> => {
    for (const entry of controls.ancestors ?? []) {
      const parent = inode(entry.parent), child = inode(entry.ino);
      const current = await inspect(parent, component(entry.name));
      if (!current || `${current.dev}:${current.ino}` !== child.identity) throw new FsError("EAGAIN");
    }
    for (const entry of controls.entries ?? []) await expectEntry(inode(entry.parent), component(entry.name), entry.expected);
    (controls as FuseMutationOptions & { [fuseCommitGuard]?: () => void })[fuseCommitGuard]?.();
  };
  const removeStage = async (directory: Inode, name: Uint8Array, node: Inode): Promise<void> => {
    const current = await inspect(directory, name);
    if (current && `${current.dev}:${current.ino}` === node.identity) success(await binding.realUnlink(directory.fd, name, 0));
  };
  const run = async <Value>(node: Inode, controls: FuseMutationOptions, action: () => Promise<Value>,
    cleanup?: (value: Value) => Promise<void>, held?: Handle | DirectoryHandle, preserveReceipt = false): Promise<Value> => {
    const signal = controls.signal;
    check();
    signal?.throwIfAborted();
    if (controls.ancestors !== undefined && !Array.isArray(controls.ancestors)) throw new FsError("EINVAL");
    if (controls.entries !== undefined && !Array.isArray(controls.entries)) throw new FsError("EINVAL");
    if (controls.trusted !== undefined && typeof controls.trusted !== "boolean") throw new FsError("EINVAL");
    if (!controls.trusted && (controls.ancestors?.length || controls.entries?.length
      || (controls as FuseMutationOptions & { [fuseCommitGuard]?: () => void })[fuseCommitGuard])) throw new FsError("ENOTSUP");
    let finish!: () => void;
    const admitted = new Promise<void>(resolve => { finish = resolve; });
    pending.add(admitted);
    node.pending.add(admitted);
    held?.pending.add(admitted);
    let failed = false;
    try {
      if (controls.trusted) await guards(controls);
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
      check();
      if (options.ownCleanup || options.expected !== undefined && !options.trusted) throw new FsError("ENOTSUP");
      const controls = { ...options }, name = component(input), directory = inode(parent);
      const { flag, access = "write", mode = 0o666 } = controls;
      if (!["w", "wx", "a", "ax"].includes(flag) || !["read", "write", "readwrite"].includes(access)
        || !Number.isInteger(mode) || mode < 0 || mode > 0o7777) throw new FsError("EINVAL");
      return run(directory, controls, async () => {
        if (controls.expected !== undefined) await expectEntry(directory, name, controls.expected);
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
    async publish(parent, input, source, controls) {
      check();
      if (!controls.trusted || controls.ownCleanup || controls.backup || controls.remove?.length || controls.preserveIdentity) throw new FsError("ENOTSUP");
      const directory = inode(parent), name = component(input);
      const io = controls.signal ? { signal: controls.signal } : {};
      const maximum = controls.maxBytes ?? Infinity;
      if (maximum !== Infinity && (!Number.isSafeInteger(maximum) || maximum < 0)) throw new FsError("EINVAL");
      return run(directory, controls, async () => {
        await expectEntry(directory, name, controls.expected);
        const temporary = new TextEncoder().encode(`.safe-fs-${randomUUID()}`);
        const stage = await core.create!(parent, temporary, { flag: "wx", access: "write", mode: 0o600, ...io });
        let committed = false, released = false, failed = false;
        try {
          let position = 0n;
          for await (const chunk of source) {
            controls.signal?.throwIfAborted();
            if (!(chunk instanceof Uint8Array)) throw new FsError("EINVAL");
            if (maximum !== Infinity && BigInt(chunk.length) > BigInt(maximum) - position) throw new FsError("EFBIG");
            let offset = 0;
            while (offset < chunk.length) {
              const count = await core.write!(stage.ino, stage.fh, position, chunk.subarray(offset), io);
              if (!count) throw new FsError("EIO");
              offset += count; position += BigInt(count);
            }
          }
          await core.setattr!(stage.ino, { mode: controls.mode ?? 0o666,
            ...(controls.atimeNs === undefined ? {} : { atimeNs: controls.atimeNs }),
            ...(controls.mtimeNs === undefined ? {} : { mtimeNs: controls.mtimeNs }) }, stage.fh, io);
          released = true; await core.release(stage.ino, stage.fh);
          await guards(controls);
          await expectEntry(directory, name, controls.expected);
          controls.signal?.throwIfAborted();
          success(await binding.realRename(directory.fd, temporary, directory.fd, name, controls.expected === null ? 1 : 0));
          committed = true;
          return { ino: stage.ino, attr: snapshot(success(await binding.realGetattr(inode(stage.ino).fd)).stat) };
        } catch (error) { failed = true; throw error; }
        finally {
          await settleCleanup(async () => {
            const results = await Promise.allSettled([
              ...released ? [] : [core.release(stage.ino, stage.fh)],
              ...!committed || failed ? [(async () => {
                try { if (!committed) await removeStage(directory, temporary, inode(stage.ino)); }
                finally { await core.forget(stage.ino, 1); }
              })()] : [],
            ]);
            for (const result of results) if (result.status === "rejected") throw result.reason;
          }, failed);
        }
      }, undefined, undefined, true);
    },
    async publishSymlink(parent, input, target, controls) {
      check();
      if (!controls.trusted || controls.ownCleanup || controls.backup || controls.remove?.length) throw new FsError("ENOTSUP");
      const directory = inode(parent), name = component(input);
      const io = controls.signal ? { signal: controls.signal } : {};
      return run(directory, controls, async () => {
        await expectEntry(directory, name, controls.expected);
        const temporary = new TextEncoder().encode(`.safe-fs-${randomUUID()}`);
        const stage = await core.symlink!(parent, temporary, target, io);
        let committed = false, failed = false;
        try {
          await core.setattr!(stage.ino, {
            ...(controls.atimeNs === undefined ? {} : { atimeNs: controls.atimeNs }),
            ...(controls.mtimeNs === undefined ? {} : { mtimeNs: controls.mtimeNs }) }, undefined, io);
          await guards(controls);
          await expectEntry(directory, name, controls.expected);
          controls.signal?.throwIfAborted();
          success(await binding.realRename(directory.fd, temporary, directory.fd, name, controls.expected === null ? 1 : 0));
          committed = true;
          return { ino: stage.ino, attr: snapshot(success(await binding.realGetattr(inode(stage.ino).fd)).stat) };
        } catch (error) { failed = true; throw error; }
        finally {
          if (!committed || failed) await settleCleanup(async () => {
            try { if (!committed) await removeStage(directory, temporary, inode(stage.ino)); }
            finally { await core.forget(stage.ino, 1); }
          }, failed);
        }
      }, undefined, undefined, true);
    },
    async mkdir(parent, input, mode, controls = {}) {
      check();
      const directory = inode(parent), name = component(input);
      if (controls.ownCleanup) throw new FsError("ENOTSUP");
      if (controls.expected !== undefined && controls.expected !== null) throw new FsError("ENOTSUP");
      if (!Number.isInteger(mode) || mode < 0 || mode > 0o7777) throw new FsError("EINVAL");
      return run(directory, controls, async () => acquire(success(await binding.realMkdir(directory.fd, name, mode)), controls),
        entry => forget(inode(entry.ino), 1, false));
    },
    async unlink(parent, input, controls = {}) {
      check();
      const directory = inode(parent), name = component(input);
      if (controls.expected !== undefined && !controls.trusted || controls.returnReceipt) throw new FsError("ENOTSUP");
      await run(directory, controls, async () => {
        if (controls.expected !== undefined) await expectEntry(directory, name, controls.expected);
        success(await binding.realUnlink(directory.fd, name, 0));
      }, undefined, undefined, true);
    },
    async rmdir(parent, input, controls = {}) {
      check();
      const directory = inode(parent), name = component(input);
      if (controls.expected !== undefined && !controls.trusted || controls.returnReceipt) throw new FsError("ENOTSUP");
      await run(directory, controls, async () => {
        if (controls.expected !== undefined) await expectEntry(directory, name, controls.expected);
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
    async link(ino, parent, input, controls = {}) {
      check();
      const node = inode(ino), directory = inode(parent), name = component(input);
      if (controls.expected !== undefined && controls.expected !== null && !controls.trusted) throw new FsError("ENOTSUP");
      return run(node, controls, () => run(directory, controls, async () => {
        if (controls.expected !== undefined && controls.expected !== null) {
          await expectEntry(directory, name, controls.expected);
          const temporary = new TextEncoder().encode(`.safe-fs-${randomUUID()}`);
          success(await binding.realLink(node.fd, directory.fd, temporary));
          let committed = false, failed = false;
          try {
            await guards(controls);
            await expectEntry(directory, name, controls.expected);
            controls.signal?.throwIfAborted();
            success(await binding.realRename(directory.fd, temporary, directory.fd, name, 0));
            committed = true;
          } catch (error) { failed = true; throw error; }
          finally { if (!committed) await settleCleanup(() => removeStage(directory, temporary, node), failed); }
        } else success(await binding.realLink(node.fd, directory.fd, name));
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
      const signal = controls.signal;
      return run(held.node, controls, () => {
        // The native append observes this open description's cursor. Different
        // handles may append concurrently; this handle keeps write/seek together.
        const appending = held.appendQueue.then(async () => {
          signal?.throwIfAborted();
          const result = success(await binding.realAppend(held.fd, owned));
          if (!Number.isSafeInteger(result.count) || result.count! < 0 || result.count! > owned.length
            || result.position !== undefined && (typeof result.position !== "bigint" || result.position < 0n || result.position > 0x7fffffffffffffffn)) throw new FsError("EIO");
          return { count: result.count!, ...(result.position === undefined ? {} : { position: result.position }) };
        });
        held.appendQueue = appending.then(() => {}, () => {});
        return appending;
      }, undefined, held, true);
    },
    async setattr(ino, changes, fh, controls = {}) {
      check();
      if (controls.expected !== undefined && !controls.trusted) throw new FsError("ENOTSUP");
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
        if (controls.expected !== undefined) {
          const prior = revisions.get(controls.expected), current = snapshot(success(await binding.realGetattr(node.fd)).stat);
          if (!prior || !sameRevision(prior, current)) throw new FsError("EAGAIN");
        }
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
    delete core.link;
  }
  return core;
}
