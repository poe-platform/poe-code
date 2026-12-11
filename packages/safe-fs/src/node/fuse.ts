import { constants } from "node:os";
import { constants as fsConstants } from "node:fs";
import { realpath } from "node:fs/promises";
import { spawn } from "node:child_process";
import { Socket } from "node:net";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { kernelMountOwnerEntry, unmountOwnedKernelMount } from "#safe-fs-native-seek";
import { FsError, isFsError } from "../contracts/errors.js";
import type { ExactFileStat } from "../contracts/object.js";
import type { FuseFileSystem, FuseInode, FuseFileHandle, FuseDirectoryHandle } from "../contracts/fuse.js";
import { fuseGetattrBacking, resolveFuseIdentity, type FuseBackings } from "../fs/fuse-identity.js";

import { loadNativeSeekBinding } from "./native-seek.js";
import type { NativeKernelEvent as Event, NativeKernelSession as NativeSession, NativeKernelBinding } from "../native/loader.js";

type Inode = { id: bigint; token: FuseInode; references: number; handles: number; active: number;
  files: Set<FuseFileHandle>;
  backings?: FuseBackings;
  identity?: Awaited<ReturnType<typeof resolveFuseIdentity>> };
type Handle = { inode: Inode; kind: "file"; token: FuseFileHandle } |
  { inode: Inode; kind: "directory"; token: FuseDirectoryHandle;
      cursor: DirectoryCursor; checkpoints: Map<bigint, DirectoryCursor>;
      page?: { start: bigint; end: bigint; entries: { name: Uint8Array; mode: number; offset: bigint }[] } };
type DirectoryCursor = {
  position: bigint; offset: bigint; anchor: bigint; power: bigint; distance: bigint;
};
// Kernel cookies 1 and 2 belong to the synthetic dot entries; backend offsets
// remain opaque and start at zero.
const initialCursor = (): DirectoryCursor => ({ position: 2n, offset: 0n, anchor: 0n, power: 1n, distance: 0n });
function advanceCursor(cursor: DirectoryCursor, offset: bigint): DirectoryCursor {
  if (typeof offset !== "bigint" || offset <= 0n || offset > U64_MAX
      || offset === cursor.offset || offset === cursor.anchor) throw new FsError("EIO");
  const position = cursor.position + 1n;
  if (position > I64_MAX) throw new FsError("ENOSPC");
  const distance = cursor.distance + 1n;
  return distance === cursor.power
    ? { position, offset, anchor: offset, power: cursor.power * 2n, distance: 0n }
    : { ...cursor, position, offset, distance };
}
function checkpoint(handle: Extract<Handle, { kind: "directory" }>, cursor: DirectoryCursor): void {
  handle.checkpoints.delete(cursor.position);
  handle.checkpoints.set(cursor.position, cursor);
  if (handle.checkpoints.size > 32) handle.checkpoints.delete(handle.checkpoints.keys().next().value!);
}
const U64_MAX = (1n << 64n) - 1n;
const I64_MAX = (1n << 63n) - 1n;
const types = { file: 0o100000, directory: 0o040000, symlink: 0o120000, character: 0o020000, fifo: 0o010000, socket: 0o140000 } as const;

function attributes(ino: bigint, attr: ExactFileStat) {
  const type = types[attr.type as keyof typeof types];
  if (type === undefined || !["file", "directory", "symlink"].includes(attr.type)) throw new FsError("ENOTSUP");
  const nlink = attr.nlink ?? 1n;
  const allocatedBytes = attr.allocatedBytes ?? attr.size;
  const blocks = (allocatedBytes + 511n) / 512n;
  if (attr.size < 0n || attr.size > I64_MAX || nlink < 0n || nlink > 0xffffffffn || allocatedBytes < 0n || blocks > I64_MAX)
    throw Object.assign(new Error("Kernel metadata overflow"), { code: "EOVERFLOW" });
  const time = (value = 0n) => {
    let sec = value / 1_000_000_000n, nsec = value % 1_000_000_000n;
    if (nsec < 0) { sec--; nsec += 1_000_000_000n; }
    if (sec < -(1n << 63n) || sec > I64_MAX) throw Object.assign(new Error("Kernel metadata overflow"), { code: "EOVERFLOW" });
    return [sec, Number(nsec)] as const;
  };
  const [atimeSec, atimeNsec] = time(attr.atimeNs);
  const [mtimeSec, mtimeNsec] = time(attr.mtimeNs);
  const [ctimeSec, ctimeNsec] = time(attr.ctimeNs);
  return { ino, mode: type | (attr.mode ?? (attr.type === "directory" ? 0o755 : 0o644)),
    uid: attr.uid ?? process.getuid!(), gid: attr.gid ?? process.getgid!(), nlink, size: attr.size, blocks,
    atimeSec, atimeNsec, mtimeSec, mtimeNsec, ctimeSec, ctimeNsec };
}
function errno(error: unknown): number {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string")
    return (constants.errno as Record<string, number>)[error.code] ?? constants.errno.EIO;
  return error instanceof Error && error.name === "AbortError" ? constants.errno.EINTR : constants.errno.EIO;
}

/** Exclusively owns core (or a private scoped view) until destroy completes.
 * Kernel path traversal uses the caller's process namespace; this mount is not a
 * sandbox. Entries requiring shared-runtime boundary semantics reject ENOTSUP.
 */
export async function mountFuseFileSystem(core: FuseFileSystem, mountpoint: string): Promise<{ destroy(): Promise<void> }> {
  const root: Inode = { id: 1n, token: core.root, references: 0, handles: 0, active: 0, files: new Set() };
  const inodes = new Map<bigint, Inode>([[1n, root]]);
  const identities = new WeakMap<FuseInode, Inode>([[core.root, root]]);
  const backingInodes = new Map<object, Map<object | string, Inode>>();
  const handles = new Map<bigint, Handle>();
  const controllers = new Map<bigint, AbortController>();
  const earlyInterrupts = new Set<bigint>();
  const pending = new Set<Promise<void>>();
  const releases = new Set<Promise<void>>();
  let nextInode = 1n, nextHandle = 0n;
  let native: NativeSession | undefined;
  let ownerSocket: Socket | undefined;
  let ownerExit: Promise<number | null> | undefined;
  const mountNonce = randomBytes(16).toString("hex");
  let ownedMountId: string | undefined;
  let closing = false, destruction: Promise<void> | undefined, firstCleanupError: unknown;
  let resolveReady!: () => void, rejectReady!: (error: unknown) => void;
  const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  // A synchronous native mount failure occurs before the await below.
  void ready.catch(() => {});
  const recordCleanup = (error: unknown) => { firstCleanupError ??= error; };
  const retire = async (inode: Inode) => {
    if (inode !== root && inode.references === 0 && inode.handles === 0 && inode.active === 0) {
      inodes.delete(inode.id);
      if (identities.get(inode.token) === inode) identities.delete(inode.token);
      if (inode.identity) {
        const entries = backingInodes.get(inode.identity.domain);
        if (entries?.get(inode.identity.node) === inode) {
          entries.delete(inode.identity.node);
          if (!entries.size) backingInodes.delete(inode.identity.domain);
        }
      }
      await core.forget(inode.token, 1);
    }
  };
  const acquire = async (token: FuseInode, identity: Inode["identity"], backings: FuseBackings, signal: AbortSignal): Promise<{ inode: Inode; retained: boolean }> => {
    // Overlay tokens can switch backing storage during copy-up. A new backing
    // inode must not inherit the kernel identity of retained lower readers.
    let inode = token === core.root ? root : identity
      ? backingInodes.get(identity.domain)?.get(identity.node) : identities.get(token);
    // A stable resource ID can outlive a retained version (for example WebDAV
    // PUT). Reuse an alias only while its canonical token still names that
    // resource; old handles and O_PATH lookups keep their own inode alive.
    while (identity && inode && inode.token !== token) {
      const candidate = inode;
      let current: Inode["identity"];
      candidate.active++;
      try { current = await resolveFuseIdentity(core, candidate.token, { signal }); }
      catch (error) { if (!isFsError(error, "ENOENT") && !isFsError(error, "EAGAIN")) throw error; }
      finally { candidate.active--; await retire(candidate); }
      signal.throwIfAborted();
      inode = backingInodes.get(identity.domain)?.get(identity.node);
      // Another lookup may have installed the replacement while we checked.
      if (inode !== candidate) continue;
      if (!current || current.domain !== identity.domain || current.node !== identity.node) inode = undefined;
      break;
    }
    const retained = !inode;
    if (!inode) {
      do { nextInode++; } while (nextInode === 0xffffffffn);
      if (nextInode > U64_MAX) throw new FsError("ENOSPC");
      inode = { id: nextInode, token, references: 0, handles: 0, active: 0, files: new Set(), identity, backings };
      identities.set(token, inode); inodes.set(inode.id, inode);
      if (identity) {
        let entries = backingInodes.get(identity.domain);
        if (!entries) { entries = new Map(); backingInodes.set(identity.domain, entries); }
        entries.set(identity.node, inode);
      }
    }
    inode.references++;
    return { inode, retained };
  };
  const getHandle = (event: Event, inode: Inode) => {
    const handle = event.fh === undefined ? undefined : handles.get(event.fh);
    if (!handle || handle.inode !== inode) throw new FsError("EBADF");
    return handle;
  };
  const destroy = (): Promise<void> => {
    if (destruction) return destruction;
    closing = true;
    rejectReady(new FsError("EBADF"));
    for (const controller of controllers.values()) controller.abort();
    try { native?.stop(); } catch (error) { recordCleanup(error); }
    ownerSocket?.end();
    destruction = Promise.resolve().then(async () => {
      const ownerCode = await ownerExit;
      try { await unmountOwnedKernelMount(mountNonce, ownedMountId); } catch (error) { recordCleanup(error); }
      if (ownerCode !== undefined && ownerCode !== 0) recordCleanup(new Error("FUSE lifetime owner failed"));
      while (pending.size) await Promise.allSettled([...pending]);
      try { await core.destroy(); } catch (error) { recordCleanup(error); }
      handles.clear(); inodes.clear(); backingInodes.clear(); controllers.clear(); earlyInterrupts.clear();
      if (firstCleanupError !== undefined) throw firstCleanupError;
    });
    return destruction;
  };
  async function dispatch(event: Event): Promise<void> {
    let cleanup: (() => Promise<void>) | undefined;
    let inode: Inode | undefined;
    let commitDirectory: ((entries: number) => void) | undefined;
    const controller = new AbortController();
    const interruptedEarly = earlyInterrupts.delete(event.id);
    if (event.interrupted || interruptedEarly || closing) controller.abort();
    controllers.set(event.id, controller);
    const signal = controller.signal;
    try {
      inode = inodes.get(event.ino);
      if (!inode) throw new FsError("EBADF");
      inode.active++;
      if (event.op === "forget") {
        if (event.count <= 0n || event.count > BigInt(inode.references)) throw new FsError("EINVAL");
        const count = Number(event.count);
        inode.references -= count;
        return;
      }
      if (event.op === "release" || event.op === "releasedir") {
        const handle = getHandle(event, inode);
        if ((event.op === "release") !== (handle.kind === "file")) throw new FsError("EBADF");
        handles.delete(event.fh!); inode.handles--;
        if (handle.kind === "file") {
          inode.files.delete(handle.token);
          await core.release(inode.token, handle.token);
        }
        else await core.releasedir(inode.token, handle.token);
        native?.reply(event.id, {});
        return;
      }
      signal.throwIfAborted();
      let reply: object;
      switch (event.op) {
        case "lookup": {
          const entry = await core.lookup(inode.token, event.name!, { signal });
          cleanup = () => core.forget(entry.ino, 1);
          signal.throwIfAborted();
          if (entry.boundary !== undefined) throw new FsError("ENOTSUP");
          const attr = attributes(1n, entry.attr);
          const backings: FuseBackings = new Map();
          const options = { signal, [fuseGetattrBacking]: backings };
          const identity = await resolveFuseIdentity(core, entry.ino, options);
          signal.throwIfAborted();
          const { inode: found, retained } = await acquire(entry.ino, identity, backings, signal);
          cleanup = async () => { found.references--; await retire(found); };
          // One backing lookup pins the canonical token until every kernel
          // lookup, handle and in-flight request is gone, including alias lookups.
          if (!retained) await core.forget(entry.ino, 1);
          reply = { attr: { ...attr, ino: found.id } };
          break;
        }
        case "getattr": {
          const handle = event.fh === undefined ? undefined : getHandle(event, inode);
          // Linux can omit FUSE_GETATTR_FH, including for metadata-only O_PATH.
          const fh = handle?.kind === "file" ? handle.token : inode.files.values().next().value;
          // LOOKUP also pins metadata for O_PATH, which never sends OPEN.
          const options = { signal, [fuseGetattrBacking]: inode.backings };
          reply = { attr: attributes(inode.id, await core.getattr(inode.token, fh, options)) };
          break;
        }
        case "access":
          if (event.mask & 2) throw new FsError("EROFS");
          await core.access(inode.token, event.mask, { signal });
          reply = {};
          break;
        case "open": case "opendir": {
          if ((event.flags & (fsConstants.O_WRONLY | fsConstants.O_RDWR)) !== 0) throw new FsError("EROFS");
          // Linux close can return before RELEASE finishes closing the backing
          // handle. Drain admitted releases across all inodes before quota admission.
          if (event.op === "open" && releases.size) {
            await Promise.allSettled(releases);
            signal.throwIfAborted();
          }
          if (++nextHandle > U64_MAX) throw new FsError("ENOSPC");
          const id = nextHandle, owner = inode;
          const handle: Handle = event.op === "open"
            ? { inode, kind: "file", token: await core.open(inode.token, { access: "read", signal }) }
            : { inode, kind: "directory", token: await core.opendir(inode.token, { signal }),
                cursor: initialCursor(), checkpoints: new Map() };
          cleanup = async () => {
            if (handles.delete(id)) owner.handles--;
            if (handle.kind === "file") {
              owner.files.delete(handle.token);
              await core.release(owner.token, handle.token);
            }
            else await core.releasedir(owner.token, handle.token);
            await retire(owner);
          };
          signal.throwIfAborted();
          handles.set(id, handle); inode.handles++;
          if (handle.kind === "file") inode.files.add(handle.token);
          reply = { fh: id };
          if (handle.kind === "file") {
            let info;
            try { info = await core.fileInfo?.(inode.token, handle.token, { signal }); }
            catch (error) { if (!isFsError(error, "ENOTSUP")) throw error; }
            // Unknown capability preserves existing opens; only an explicit
            // sequential handle disables kernel seeking.
            reply = { fh: id, nonseekable: info?.seekable === false };
          }
          break;
        }
        case "read": {
          const handle = getHandle(event, inode);
          if (handle.kind !== "file") throw new FsError("EBADF");
          let bytes = await core.read(inode.token, handle.token, event.offset, event.size, { signal });
          if (!(bytes instanceof Uint8Array) || bytes.length > event.size) throw new FsError("EIO");
          if (bytes.length > 0 && bytes.length < event.size) {
            const joined = new Uint8Array(event.size);
            joined.set(bytes);
            let total = bytes.length;
            while (total < event.size) {
              signal.throwIfAborted();
              bytes = await core.read(inode.token, handle.token, event.offset + BigInt(total), event.size - total, { signal });
              if (!(bytes instanceof Uint8Array) || bytes.length > event.size - total) throw new FsError("EIO");
              if (bytes.length === 0) break;
              joined.set(bytes, total);
              total += bytes.length;
            }
            bytes = joined.subarray(0, total);
          }
          reply = { bytes };
          break;
        }
        case "readlink":
          reply = { bytes: await core.readlink(inode.token, { signal }) };
          break;
        case "readdir": {
          const handle = getHandle(event, inode);
          if (handle.kind !== "directory") throw new FsError("EBADF");
          if (event.offset < 0n) throw new FsError("EINVAL");
          const replyPage = (entries: { name: Uint8Array; mode: number; offset: bigint }[], start: number) => {
            let remaining = Math.min(event.size, 4096);
            const selected = [];
            for (let index = start; index < entries.length; index++) {
              const entry = entries[index]!;
              const packed = Math.ceil((24 + entry.name.byteLength) / 8) * 8;
              if (packed > remaining) {
                if (!selected.length) throw new FsError("EINVAL");
                break;
              }
              remaining -= packed;
              selected.push(entry);
            }
            return selected;
          };
          const cached = handle.page;
          if (event.offset < 2n || cached && event.offset >= cached.start && event.offset < cached.end) {
            // One retained backing page (128 names, at most 32,640 name bytes),
            // reused only after the same directory handle revalidates authority.
            const validation = await core.readdir(inode.token, handle.token, handle.cursor.offset, 0, { signal });
            signal.throwIfAborted();
            if (!Array.isArray(validation.entries) || validation.entries.length !== 0 || validation.eof !== false)
              throw new FsError("EIO");
            reply = { entries: event.offset < 2n
              ? replyPage([
                  { name: new Uint8Array([46]), mode: types.directory, offset: 1n },
                  { name: new Uint8Array([46, 46]), mode: types.directory, offset: 2n },
                ], Number(event.offset))
              : replyPage(cached!.entries, Number(event.offset - cached!.start)) };
            break;
          }
          let cursor = initialCursor();
          if (handle.cursor.position <= event.offset) cursor = handle.cursor;
          for (const candidate of handle.checkpoints.values())
            if (candidate.position > cursor.position && candidate.position <= event.offset) cursor = candidate;
          const pageAt = async (position: DirectoryCursor, maximum: number) => {
            signal.throwIfAborted();
            const page = await core.readdir(inode!.token, handle.token, position.offset, maximum, { signal });
            if (!Array.isArray(page.entries) || page.entries.length > maximum || typeof page.eof !== "boolean"
                || page.entries.length === 0 && !page.eof) throw new FsError("EIO");
            return page;
          };
          while (cursor.position < event.offset) {
            const count = Number(event.offset - cursor.position > 256n ? 256n : event.offset - cursor.position);
            const page = await pageAt(cursor, count);
            if (!page.entries.length) throw new FsError("EAGAIN");
            for (const entry of page.entries) cursor = advanceCursor(cursor, entry.nextOffset);
          }
          const start = cursor;
          const page = await pageAt(cursor, 128);
          const positions: DirectoryCursor[] = [];
          const entries: { name: Uint8Array; mode: number; offset: bigint }[] = [];
          for (const entry of page.entries) {
            const mode = types[entry.type as keyof typeof types];
            if (mode === undefined) throw new FsError("ENOTSUP");
            if (!(entry.name instanceof Uint8Array) || !entry.name.byteLength || entry.name.byteLength > 255
                || entry.name.includes(0) || entry.name.includes(47)
                || entry.name.length === 1 && entry.name[0] === 46
                || entry.name.length === 2 && entry.name[0] === 46 && entry.name[1] === 46)
              throw new FsError("EIO");
            cursor = advanceCursor(cursor, entry.nextOffset);
            positions.push(cursor);
            entries.push({ name: new Uint8Array(entry.name), mode, offset: cursor.position });
          }
          const selected = replyPage(entries, 0);
          reply = { entries: selected };
          commitDirectory = count => {
            if (!Number.isSafeInteger(count) || count < 0 || count > selected.length) throw new FsError("EIO");
            checkpoint(handle, start);
            if (count) checkpoint(handle, positions[count - 1]!);
            // Commit retained data only after the kernel accepts the reply.
            // The backend cursor is at the end of its one bounded lookahead page.
            handle.cursor = cursor;
            handle.page = { start: start.position, end: cursor.position, entries };
          };
          break;
        }
        default: throw new FsError("ENOTSUP");
      }
      signal.throwIfAborted();
      const result = native?.reply(event.id, reply);
      if (result?.errno === 0) {
        commitDirectory?.(result.entries);
        cleanup = undefined;
      }
    } catch (error) {
      if (event.op === "forget" || event.op === "release" || event.op === "releasedir") recordCleanup(error);
      if (event.op !== "forget") native?.reply(event.id, { errno: errno(signal.aborted ? signal.reason : error) });
    } finally {
      if (cleanup) {
        try { await cleanup(); } catch (error) { recordCleanup(error); }
      }
      controllers.delete(event.id);
      if (inode) { inode.active--; await retire(inode); }
    }
  }
  const receive = (event: Event) => {
    try {
      if (event.op === "ready") { if (!closing) resolveReady(); return; }
      if (event.op === "stopped") {
        if (event.code !== 0) recordCleanup(new Error("FUSE session stopped: " + event.code));
        void destroy().catch(() => {});
        return;
      }
      if (event.op === "interrupt") {
        const controller = controllers.get(event.id);
        if (controller) controller.abort(); else if (!closing) earlyInterrupts.add(event.id);
        return;
      }
      if (closing) return;
      const operation = dispatch(event);
      pending.add(operation);
      if (event.op === "release") releases.add(operation);
      void operation.finally(() => { pending.delete(operation); releases.delete(operation); }).catch(recordCleanup);
    } catch (error) {
      recordCleanup(error);
      void destroy().catch(() => {});
    }
  };
  let binding: NativeKernelBinding;
  try {
    if (process.platform !== "linux") throw new FsError("ENOTSUP");
    binding = await loadNativeSeekBinding() as unknown as NativeKernelBinding;
    if (typeof binding.mount !== "function" || typeof binding.socketPair !== "function") throw new FsError("ENOTSUP");
    mountpoint = await realpath(mountpoint);
    const pair = binding.socketPair();
    try {
      const owner = spawn(process.execPath, [fileURLToPath(kernelMountOwnerEntry), "--safe-fs-mount-owner", mountpoint, mountNonce],
        { detached: true, stdio: ["ignore", "ignore", "inherit", pair[1], "ipc"] });
      owner.on("error", recordCleanup);
      ownerExit = new Promise(resolve => {
        owner.once("exit", (code) => resolve(code));
        owner.once("error", () => resolve(null));
      });
      binding.closeDescriptor(pair[1]); pair[1] = -1;
      await new Promise<void>((resolve, reject) => {
        const fail = (error: Error) => { clearTimeout(timer); reject(error); };
        const timer = setTimeout(() => {
          try { if (owner.pid) process.kill(-owner.pid, "SIGKILL"); } catch { /* The owner may already have exited. */ }
          fail(Object.assign(new Error("FUSE mount owner startup exceeded 10 seconds"), { code: "ETIMEDOUT" }));
        }, 10_000);
        owner.once("error", fail);
        owner.once("exit", (code, signal) => fail(new Error("FUSE mount owner exited before readiness: " + (signal ?? code))));
        owner.once("message", value => {
          const message = value as { ready?: boolean; mountId?: string; error?: { code: string; message: string } };
          if (message.error) return fail(Object.assign(new Error(message.error.message), { code: message.error.code }));
          if (message.ready !== true || typeof message.mountId !== "string" || !/^[0-9]+$/.test(message.mountId))
            return fail(new Error("Invalid FUSE mount owner readiness"));
          ownedMountId = message.mountId;
          clearTimeout(timer);
          resolve();
        });
      });
      const descriptor = binding.receiveDescriptor(pair[0]);
      ownerSocket = new Socket({ fd: pair[0], readable: true, writable: true });
      pair[0] = -1;
      ownerSocket.on("error", error => { recordCleanup(error); void destroy().catch(() => {}); });
      ownerSocket.on("end", () => { void destroy().catch(() => {}); });
      ownerSocket.resume();
      native = binding.mount(descriptor, receive);
    } finally {
      for (const fd of pair) if (fd >= 0) binding.closeDescriptor(fd);
    }
    await ready;
    return { destroy };
  } catch (error) {
    await destroy().catch(() => {});
    throw error;
  }
}
