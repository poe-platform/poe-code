import { FsError } from "../../contracts/errors.js";
import { finishCleanup } from "../../contracts/cleanup.js";
import { composeAbortSignals } from "../../contracts/abort.js";
import { fileOffset } from "../../contracts/object.js";
import type { FsOptions } from "../../contracts/filesystem.js";
import type { ByteSource } from "../../contracts/io.js";
import type { FuseFileSystem, FuseInode, FuseFileHandle, FuseOpenOptions, FuseStat, FuseRevision, FuseMutationOptions } from "../../contracts/fuse.js";
import { scopeFuseFileSystem } from "../fuse-scoped.js";
import { registerFuseIdentity, resolveFuseIdentity } from "../fuse-identity.js";
import { inheritFuseRuntimeIdentity } from "../fuse-runtime-identity.js";
import { fuseAtomicInspections, fuseCommitGuard } from "../fuse-atomic.js";

export interface ObjectPublicationVersion {
  readonly publicationToken?: string;
  readonly stat: FuseStat & { readonly revision: FuseRevision };
  read(offset: bigint, count: number, options?: FsOptions): Promise<Uint8Array>;
  close(): Promise<void>;
}
export interface ObjectPublicationStaging {
  readPage(index: bigint, options?: FsOptions): Promise<Uint8Array | undefined>;
  /** Own acknowledged bytes; rejection leaves the page unchanged. */
  writePage(index: bigint, bytes: Uint8Array, options?: FsOptions): Promise<void>;
  /** Atomically drop pages beyond size and zero the retained partial page's tail.
   * Rejection leaves staging unchanged; acknowledge committed work on abort. */
  truncate(size: bigint, options?: FsOptions): Promise<void>;
  close(): Promise<void>;
}
/** A single native backend owns namespace, inode lifetime and version storage.
 * These hooks use its own acquired handles, including renamed/unlinked files.
 * Acquisition atomically pins one generation. Publication compares and replaces
 * that inode's generation, returns its immutable lease and acknowledges committed
 * work even after cancellation. Rejection leaves the generation unchanged.
 * Namespace operations observe the same generations and revision receipts.
 * While a generation is retained, getattr, lookup and leases return the same
 * receipt. Namespace-only rename, link and unlink preserve that receipt.
 * Every content mutation, including handle-less setattr and identity-preserving
 * publication, advances the generation without changing leased bytes. Leases
 * and handles retain records after unlink, replacement and final forget.
 * Apply policy wrappers outside the completed provider, never around only the
 * namespace operations. A former pathname cannot select another object. */
export interface ObjectPublicationStore extends FuseFileSystem {
  acquireVersion(ino: FuseInode, fh: FuseFileHandle, options: FsOptions): Promise<ObjectPublicationVersion>;
  publishVersion?(ino: FuseInode, fh: FuseFileHandle, expected: FuseRevision, source: ByteSource,
    options: FsOptions & { readonly previousToken?: string; readonly size: bigint; readonly mode: number }): Promise<ObjectPublicationVersion>;
  /** Each call owns a fresh private image, even for two handles on one inode. */
  createStaging?(ino: FuseInode, fh: FuseFileHandle, options: FsOptions & { readonly chunkBytes: number; readonly maxFileBytes: number }): Promise<ObjectPublicationStaging>;
}
export interface ObjectPublicationOptions {
  readonly chunkBytes?: number;
  readonly maxStagedBytes?: number;
  readonly maxStagedPages?: number;
  readonly maxFileBytes?: number;
  readonly maxOpenFiles?: number;
}
interface File {
  ino: FuseInode;
  fh: FuseFileHandle;
  access: "read" | "write" | "readwrite";
  range?: { start: bigint; end?: bigint };
  synchronization?: "data" | "all";
  head?: ObjectPublicationVersion;
  size: bigint;
  inheritedSize: bigint;
  modifiedAt: bigint;
  dirty: boolean;
  pages: Map<bigint, Uint8Array>;
  staging?: ObjectPublicationStaging;
  failure?: { reason: unknown };
  queue: Promise<unknown>;
  closing?: Promise<void>;
}

/** Take ownership of a native backend and expose immutable leases with bounded
 * private page storage. The caller must not expose the transferred backend. */
export function createObjectPublicationFuseFileSystem(store: ObjectPublicationStore,
  options: ObjectPublicationOptions = {}): FuseFileSystem {
  const chunkBytes = options.chunkBytes ?? 65536;
  const maxStagedBytes = options.maxStagedBytes ?? Infinity, maxStagedPages = options.maxStagedPages ?? Infinity;
  const maxFileBytes = options.maxFileBytes ?? Infinity, maxOpenFiles = options.maxOpenFiles ?? Infinity;
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1
    || ![maxStagedBytes, maxStagedPages, maxFileBytes, maxOpenFiles].every(value => value === Infinity || Number.isSafeInteger(value) && value > 0)
    || typeof store.acquireVersion !== "function" || store.publishVersion !== undefined && typeof store.publishVersion !== "function"
    || store.createStaging !== undefined && typeof store.createStaging !== "function") throw new TypeError("Invalid object publication configuration");
  const pageBytes = BigInt(chunkBytes);
  const acquireVersion = store.acquireVersion.bind(store), publishVersion = store.publishVersion?.bind(store);
  const createStaging = store.createStaging?.bind(store);
  const destroyStore = store.destroy.bind(store);
  const retirement = new AbortController();
  const owned = scopeFuseFileSystem(store, () => {}, retirement.signal);
  const files = new Map<FuseFileHandle, File>(), pending = new Set<Promise<unknown>>(), waiters = new Set<() => void>();
  let stagedBytes = 0, opening = 0, closed = false, destruction: Promise<void> | undefined;
  const fail = (code: ConstructorParameters<typeof FsError>[0]): never => { throw new FsError(code); };
  const check = (controls: FsOptions = {}) => { if (closed) fail("EBADF"); controls.signal?.throwIfAborted(); };
  const unguarded = (controls: FuseMutationOptions) => {
    if (controls.ancestors?.length || controls.entries?.length || Reflect.get(controls, fuseCommitGuard)) fail("ENOTSUP");
  };
  const track = <T>(work: Promise<T>): Promise<T> => {
    pending.add(work); void work.then(() => pending.delete(work), () => pending.delete(work)); return work;
  };
  const file = (ino: FuseInode, fh: FuseFileHandle): File => {
    const held = files.get(fh); if (!held || held.ino !== ino || held.closing) return fail("EBADF"); return held;
  };
  const queue = <T, Controls extends FsOptions>(held: File, controls: Controls, action: (controls: Controls) => Promise<T>): Promise<T> => {
    check(controls);
    const scope = composeAbortSignals([retirement.signal, ...controls.signal ? [controls.signal] : []]);
    const forwarded = { ...controls, signal: scope.signal };
    const work = held.queue.then(async () => {
      scope.signal.throwIfAborted(); if (held.failure) throw held.failure.reason;
      try { return await action(forwarded); }
      catch (error) { scope.signal.throwIfAborted(); throw error; }
    }).finally(() => scope.dispose());
    held.queue = work.catch(() => {}); return track(work);
  };
  const wake = () => { for (const notify of waiters) notify(); };
  const clearPages = (held: File) => { stagedBytes -= held.pages.size * chunkBytes; held.pages.clear(); wake(); };
  const reserve = async (controls: FsOptions) => {
    if (maxStagedBytes < chunkBytes) fail("ENOSPC");
    while (stagedBytes + chunkBytes > maxStagedBytes || stagedBytes / chunkBytes >= maxStagedPages) {
      controls.signal?.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => { waiters.delete(notify); controls.signal?.removeEventListener("abort", abort); };
        const notify = () => { cleanup(); resolve(); };
        const abort = () => { cleanup(); reject(controls.signal?.reason); };
        waiters.add(notify); controls.signal?.addEventListener("abort", abort, { once: true });
        if (controls.signal?.aborted) abort();
      });
    }
    controls.signal?.throwIfAborted(); stagedBytes += chunkBytes;
  };
  const releasePage = () => { stagedBytes -= chunkBytes; wake(); };
  const version = (value: ObjectPublicationVersion, expected: FuseStat): ObjectPublicationVersion => {
    if (!value || value.publicationToken !== undefined && (typeof value.publicationToken !== "string" || !value.publicationToken.length || value.publicationToken.length > 4096)
      || !value.stat || value.stat.type !== "file" || typeof value.stat.size !== "bigint" || value.stat.size < 0n
      || value.stat.mode !== undefined && (!Number.isInteger(value.stat.mode) || value.stat.mode < 0 || value.stat.mode > 0xffff)
      || !value.stat.revision || typeof value.stat.revision !== "object"
      || typeof value.read !== "function" || typeof value.close !== "function") return fail("EIO");
    for (const key of ["ino", "dev", "identityDomain"] as const) {
      if (expected[key] !== undefined && value.stat[key] !== expected[key]) fail("EIO");
    }
    fileOffset(value.stat.size); if (value.stat.size > maxFileBytes) fail("EFBIG");
    return Object.freeze({ ...(value.publicationToken === undefined ? {} : { publicationToken: value.publicationToken }),
      stat: Object.freeze({ ...value.stat }), read: value.read.bind(value), close: value.close.bind(value) });
  };
  const baseRead = async (held: File, offset: bigint, count: number, controls: FsOptions): Promise<Uint8Array> => {
    const available = held.inheritedSize - offset;
    const length = available <= 0n ? 0 : available < count ? Number(available) : count;
    if (!length) return new Uint8Array();
    controls.signal?.throwIfAborted();
    const data = await held.head!.read(offset, length, controls);
    controls.signal?.throwIfAborted();
    if (!(data instanceof Uint8Array) || data.byteLength !== length) return fail("EIO");
    return data.slice();
  };
  const stagedPage = async (held: File, page: bigint, controls: FsOptions): Promise<Uint8Array | undefined> => {
    controls.signal?.throwIfAborted();
    const data = await held.staging!.readPage(page, controls);
    controls.signal?.throwIfAborted();
    if (data !== undefined && (!(data instanceof Uint8Array) || data.byteLength !== chunkBytes)) return fail("EIO");
    return data;
  };
  const read = async (held: File, offset: bigint, count: number, controls: FsOptions): Promise<Uint8Array> => {
    const available = held.size - offset;
    const length = available <= 0n ? 0 : available < count ? Number(available) : count;
    const result = new Uint8Array(length);
    for (let copied = 0; copied < length;) {
      controls.signal?.throwIfAborted();
      const position = offset + BigInt(copied), page = position / pageBytes, within = Number(position % pageBytes);
      const amount = Math.min(length - copied, chunkBytes - within), dirty = held.pages.get(page);
      if (dirty) result.set(dirty.subarray(within, within + amount), copied);
      else if (held.staging) {
        await reserve(controls);
        try {
          const spilled = await stagedPage(held, page, controls);
          result.set(spilled ? spilled.subarray(within, within + amount) : await baseRead(held, position, amount, controls), copied);
        } finally { releasePage(); }
      } else result.set(await baseRead(held, position, amount, controls), copied);
      copied += amount;
    }
    return result;
  };
  const retireStaging = async (held: File) => {
    const staging = held.staging; delete held.staging;
    if (typeof staging?.close === "function") await staging.close();
  };
  const stat = (held: File, current: FuseStat): FuseStat => {
    const { allocatedBytes: ignoredAllocated, revision: ignoredRevision, ...metadata } = current;
    return { ...metadata, ...(!held.dirty ? { revision: held.head!.stat.revision } : {}), size: held.size, mtimeNs: held.modifiedAt };
  };
  const flush = async (held: File, controls: FsOptions): Promise<void> => {
    controls.signal?.throwIfAborted(); if (held.failure) throw held.failure.reason;
    if (!held.dirty) return;
    if (!publishVersion) return fail("ENOTSUP");
    const previous = held.head!, stopping = new AbortController();
    const scope = composeAbortSignals([stopping.signal, ...controls.signal ? [controls.signal] : []]);
    const forwarded = { signal: scope.signal };
    let emitted = 0n, received: ObjectPublicationVersion | undefined, failed = false;
    const source = (async function* () {
      for (let offset = 0n; offset < held.size; offset += pageBytes) {
        const data = await read(held, offset, chunkBytes, forwarded); emitted += BigInt(data.length); yield data;
      }
    })();
    try {
      received = await publishVersion(held.ino, held.fh, previous.stat.revision, source, { ...forwarded, size: held.size,
        mode: (previous.stat.mode ?? 0o666) & 0o7777, ...(previous.publicationToken === undefined ? {} : { previousToken: previous.publicationToken }) });
      const published = version(received, previous.stat);
      if (emitted !== held.size || published.stat.size !== held.size || published.stat.revision === previous.stat.revision) fail("EIO");
      held.head = published; received = undefined; held.inheritedSize = held.size;
      held.modifiedAt = published.stat.mtimeNs ?? held.modifiedAt; held.dirty = false; clearPages(held);
      let retired = false;
      try { await retireStaging(held); retired = true; }
      finally { await finishCleanup(() => previous.close(), !retired); }
    } catch (error) {
      const reason = scope.signal.aborted ? scope.signal.reason : error;
      failed = true;
      if (received || !scope.signal.aborted) held.failure = { reason: received ? error : reason };
      if (received) await finishCleanup(() => received!.close(), true);
      throw reason;
    } finally {
      stopping.abort(new FsError("ECANCELED"));
      try { await finishCleanup(() => source.return(undefined), failed); } finally { scope.dispose(); }
    }
    controls.signal?.throwIfAborted();
  };
  const synchronize = async (held: File, dataOnly: boolean, controls: FsOptions): Promise<void> => {
    if (!owned.fsync) return fail("ENOTSUP");
    if (held.head) await flush(held, controls);
    await owned.fsync(held.ino, held.fh, dataOnly, controls);
  };
  const write = async (held: File, offset: bigint, input: Uint8Array, controls: FsOptions): Promise<number> => {
    if (held.access === "read") return fail("EBADF");
    const end = offset + BigInt(input.byteLength); fileOffset(end); if (end > maxFileBytes) fail("EFBIG");
    if (!input.byteLength) return 0;
    let written = 0;
    if (createStaging) {
      try {
        if (!held.staging) {
          held.staging = await createStaging(held.ino, held.fh, { ...controls, chunkBytes, maxFileBytes });
          controls.signal?.throwIfAborted();
          if (!held.staging || ![held.staging.readPage, held.staging.writePage, held.staging.truncate, held.staging.close].every(fn => typeof fn === "function")) fail("EIO");
          const staging = held.staging;
          held.staging = Object.freeze({ readPage: staging.readPage.bind(staging), writePage: staging.writePage.bind(staging),
            truncate: staging.truncate.bind(staging), close: staging.close.bind(staging) });
        }
        while (written < input.length) {
          await reserve(controls);
          try {
            const position = offset + BigInt(written), page = position / pageBytes, within = Number(position % pageBytes);
            const count = Math.min(input.length - written, chunkBytes - within);
            let data = input.subarray(written, written + count);
            if (within || count !== chunkBytes) {
              let prior = await stagedPage(held, page, controls);
              if (!prior) { prior = new Uint8Array(chunkBytes); prior.set(await baseRead(held, page * pageBytes, chunkBytes, controls)); }
              prior.set(data, within); data = prior;
            }
            await held.staging.writePage(page, data, controls);
            written += count;
            const settledEnd = offset + BigInt(written);
            held.size = held.size > settledEnd ? held.size : settledEnd;
            held.modifiedAt = BigInt(Date.now()) * 1000000n; held.dirty = true;
          } finally { releasePage(); }
        }
      } catch (error) {
        if (!controls.signal?.aborted) held.failure = { reason: error };
        if (written) return written;
        controls.signal?.throwIfAborted(); throw error;
      }
    } else {
      const missing: bigint[] = [], first = offset / pageBytes, last = (end - 1n) / pageBytes;
      const available = Math.min(Math.floor((maxStagedBytes - stagedBytes) / chunkBytes), maxStagedPages - stagedBytes / chunkBytes);
      for (let page = first; page <= last; page++) if (!held.pages.has(page)) { if (missing.length >= available) fail("ENOSPC"); missing.push(page); }
      const additional = missing.length * chunkBytes; stagedBytes += additional;
      const prepared = new Map<bigint, Uint8Array>();
      try {
        for (const page of missing) { const data = new Uint8Array(chunkBytes); data.set(await baseRead(held, page * pageBytes, chunkBytes, controls)); prepared.set(page, data); }
        controls.signal?.throwIfAborted();
      } catch (error) { stagedBytes -= additional; wake(); throw error; }
      for (const [page, data] of prepared) held.pages.set(page, data);
      for (let copied = 0; copied < input.length;) {
        const position = offset + BigInt(copied), within = Number(position % pageBytes), count = Math.min(input.length - copied, chunkBytes - within);
        held.pages.get(position / pageBytes)!.set(input.subarray(copied, copied + count), within); copied += count;
      }
      written = input.byteLength;
    }
    held.size = held.size > end ? held.size : end; held.modifiedAt = BigInt(Date.now()) * 1000000n; held.dirty = true;
    if (held.synchronization && !controls.signal?.aborted) await synchronize(held, held.synchronization === "data", controls);
    return written;
  };
  const acquire = async (ino: FuseInode, fh: FuseFileHandle, controls: FuseOpenOptions): Promise<FuseFileHandle> => {
    const scope = composeAbortSignals([retirement.signal, ...controls.signal ? [controls.signal] : []]);
    controls = { ...controls, signal: scope.signal };
    const held: File = { ino, fh, access: controls.access ?? "read", ...(controls.synchronization ? { synchronization: controls.synchronization } : {}),
      size: 0n, inheritedSize: 0n, modifiedAt: 0n, dirty: false, pages: new Map(), queue: Promise.resolve() };
    try {
      const observed = await owned.getattr(ino, fh, controls);
      if (observed.type === "file") {
        if (held.access !== "read" && !publishVersion) fail("ENOTSUP");
        const received = await acquireVersion(ino, fh, controls.signal ? { signal: controls.signal } : {});
        try { held.head = version(received, observed); } catch (error) { await finishCleanup(() => received.close(), true); throw error; }
        controls.signal?.throwIfAborted();
        held.size = held.inheritedSize = held.head.stat.size; held.modifiedAt = held.head.stat.mtimeNs ?? 0n;
      }
      files.set(fh, held); return fh;
    } catch (error) {
      try { await finishCleanup(() => held.head?.close(), true); } finally { await finishCleanup(() => owned.release(ino, fh, { discard: true }), true); }
      controls.signal?.throwIfAborted();
      throw error;
    } finally { scope.dispose(); }
  };
  const admission = (controls: FuseOpenOptions) => {
    unguarded(controls);
    check(controls); if (files.size + opening >= maxOpenFiles) fail("EMFILE");
    if (controls.writeOperation !== undefined && controls.writeOperation !== "write" && controls.writeOperation !== "append") fail("EINVAL");
    if (controls.synchronization !== undefined && !owned.fsync) fail("ENOTSUP");
  };
  const core: FuseFileSystem = {
    ...owned,
    openReadRange(ino, start, endExclusive, controls = {}) {
      if (typeof start !== "bigint" || endExclusive !== undefined && typeof endExclusive !== "bigint") fail("EINVAL");
      fileOffset(start); if (endExclusive !== undefined) { fileOffset(endExclusive); if (endExclusive < start) fail("EINVAL"); }
      const settings = { ...controls, access: "read" as const };
      admission(settings); opening++;
      return track((async () => {
        try {
          if ((await owned.getattr(ino, undefined, settings)).type !== "file") fail("ENOTSUP");
          const fh = await acquire(ino, await owned.open(ino, settings), settings);
          file(ino, fh).range = { start, ...(endExclusive === undefined ? {} : { end: endExclusive }) };
          return fh;
        } finally { opening--; }
      })());
    },
    openSnapshot(ino, controls = {}) {
      const settings = { ...controls, access: "read" as const };
      admission(settings); opening++;
      return track((async () => {
        try {
          if ((await owned.getattr(ino, undefined, settings)).type !== "file") fail("ENOTSUP");
          return await acquire(ino, await owned.open(ino, settings), settings);
        } finally { opening--; }
      })());
    },
    open(ino, controls = {}) {
      admission(controls); opening++;
      return track((async () => {
        try {
          const native = { ...controls };
          if ((await owned.getattr(ino, undefined, controls)).type === "file") delete native.writeOperation;
          return await acquire(ino, await owned.open(ino, native), controls);
        } finally { opening--; }
      })());
    },
    create(parent, name, controls) {
      if (!owned.create || !publishVersion) return fail("ENOTSUP");
      admission({ ...controls, access: controls.access ?? "write" }); opening++;
      return track((async () => {
        let entry;
        try {
          const native = { ...controls }; delete native.writeOperation;
          entry = await owned.create!(parent, name, native);
          await acquire(entry.ino, entry.fh, { ...controls, access: controls.access ?? "write" }); return entry;
        }
        catch (error) {
          if (entry) {
            await finishCleanup(() => entry!.cleanup?.remove(), true);
            await finishCleanup(() => owned.forget(entry!.ino, 1), true);
          }
          throw error;
        }
        finally { opening--; }
      })());
    },
    createAnonymous(parent, mode, controls = {}) {
      if (!owned.createAnonymous || !publishVersion) return fail("ENOTSUP");
      admission({ ...controls, access: "readwrite" }); opening++;
      return track((async () => {
        let entry;
        try { entry = await owned.createAnonymous!(parent, mode, controls); await acquire(entry.ino, entry.fh, { ...controls, access: "readwrite" }); return entry; }
        catch (error) { if (entry) await finishCleanup(() => owned.forget(entry!.ino, 1), true); throw error; }
        finally { opening--; }
      })());
    },
    async getattr(ino, fh, controls = {}) {
      check(controls); if (fh === undefined) return owned.getattr(ino, undefined, controls);
      const held = file(ino, fh);
      return queue(held, controls, async controls => {
        if (!held.head) return owned.getattr(ino, fh, controls);
        const { expected, ...forwarded } = controls;
        if (expected !== undefined) {
          if (held.dirty) return fail("ENOTSUP");
          if (expected !== held.head.stat.revision) return fail("EAGAIN");
        }
        return stat(held, await owned.getattr(ino, fh, forwarded));
      });
    },
    fileInfo(ino, fh, controls = {}) {
      const held = file(ino, fh);
      return queue(held, controls, async controls => held.head ? { seekable: held.range === undefined, wholeFile: true, appendPosition: true, publication: "conditional" as const }
        : owned.fileInfo ? owned.fileInfo(ino, fh, controls) : fail("ENOTSUP"));
    },
    seekEnd(ino, fh, controls = {}) {
      const held = file(ino, fh);
      return queue(held, controls, async controls => held.range ? fail("ESPIPE") : held.head ? held.size : owned.seekEnd ? owned.seekEnd(ino, fh, controls) : fail("ENOTSUP"));
    },
    probeRead(ino, fh, controls = {}) {
      const held = file(ino, fh);
      return queue(held, controls, async controls => held.head ? "unknown" : owned.probeRead ? owned.probeRead(ino, fh, controls) : fail("ENOTSUP"));
    },
    read(ino, fh, offset, count, controls = {}) {
      const held = file(ino, fh); if (typeof offset !== "bigint") return fail("EINVAL"); fileOffset(offset);
      if (!Number.isSafeInteger(count) || count < 0) return fail("EINVAL");
      if (held.access === "write") return fail("EBADF");
      if (held.range) {
        if (offset < held.range.start || held.range.end !== undefined && offset > held.range.end) return fail("EINVAL");
        if (held.range.end !== undefined) count = Math.min(count, Number(held.range.end - offset));
      }
      return queue(held, controls, controls => held.head ? read(held, offset, count, controls) : owned.read(ino, fh, offset, count, controls));
    },
    write(ino, fh, offset, input, controls = {}) {
      unguarded(controls);
      const held = file(ino, fh); if (typeof offset !== "bigint") return fail("EINVAL"); fileOffset(offset); if (!(input instanceof Uint8Array)) return fail("EINVAL");
      return queue(held, controls, controls => held.head ? write(held, offset, input, controls) : owned.write ? owned.write(ino, fh, offset, input, controls) : fail("ENOTSUP"));
    },
    append(ino, fh, input, controls = {}) {
      unguarded(controls);
      const held = file(ino, fh); if (!(input instanceof Uint8Array)) return fail("EINVAL");
      return queue(held, controls, async controls => {
        if (!held.head) return owned.append ? owned.append(ino, fh, input, controls) : fail("ENOTSUP");
        const count = await write(held, held.size, input, controls); return { count, position: held.size };
      });
    },
    setattr(ino, changes, fh, controls = {}) {
      check(controls);
      if (fh === undefined) return owned.setattr ? owned.setattr(ino, changes, undefined, controls) : fail("ENOTSUP");
      const held = file(ino, fh);
      return queue(held, controls, async controls => {
        if (!held.head) return owned.setattr ? owned.setattr(ino, changes, fh, controls) : fail("ENOTSUP");
        if (Object.keys(changes).some(key => key !== "size") || changes.size === undefined || controls.ancestors?.length || controls.entries?.length) return fail("ENOTSUP");
        if (held.access === "read") return fail("EBADF");
        if (controls.expected !== undefined && (held.dirty || controls.expected !== held.head.stat.revision)) return fail("EAGAIN");
        if (typeof changes.size !== "bigint") return fail("EINVAL");
        const size = fileOffset(changes.size); if (size > maxFileBytes) fail("EFBIG");
        const { expected: ignoredExpected, ...forwarded } = controls;
        const current = await owned.getattr(ino, fh, forwarded);
        if (held.staging) try { await held.staging.truncate(size, controls); }
        catch (error) {
          if (!controls.signal?.aborted) held.failure = { reason: error };
          controls.signal?.throwIfAborted(); throw error;
        }
        for (const [page, data] of held.pages) {
          if (page * pageBytes >= size) { held.pages.delete(page); stagedBytes -= chunkBytes; }
          else if ((page + 1n) * pageBytes > size) data.fill(0, Number(size % pageBytes));
        }
        wake(); held.inheritedSize = held.inheritedSize < size ? held.inheritedSize : size; held.size = size;
        held.modifiedAt = BigInt(Date.now()) * 1000000n; held.dirty = true;
        if (held.synchronization && !controls.signal?.aborted) await synchronize(held, held.synchronization === "data", controls);
        return stat(held, current);
      });
    },
    flush(ino, fh, controls = {}) {
      const held = file(ino, fh);
      return queue(held, controls, controls => held.head ? flush(held, controls) : owned.flush ? owned.flush(ino, fh, controls) : Promise.resolve());
    },
    fsync(ino, fh, dataOnly, controls = {}) {
      const held = file(ino, fh);
      if (typeof dataOnly !== "boolean") return fail("EINVAL");
      return queue(held, controls, controls => synchronize(held, dataOnly, controls));
    },
    release(ino, fh, options) {
      const held = files.get(fh); if (!held || held.ino !== ino) return fail("EBADF");
      return held.closing ??= track(held.queue.then(async () => {
        let failed = false;
        try { if (held.head && !options?.discard) await flush(held, {}); }
        catch (error) { failed = true; throw error; }
        finally {
          clearPages(held); let stagingFailed = true;
          try { await finishCleanup(() => retireStaging(held), failed); stagingFailed = false; }
          finally {
            let leaseFailed = true;
            try { await finishCleanup(() => held.head?.close(), failed || stagingFailed); leaseFailed = false; }
            finally {
              try { await finishCleanup(() => owned.release(ino, fh, options), failed || stagingFailed || leaseFailed); }
              finally { files.delete(fh); }
            }
          }
        }
      }));
    },
    destroy() {
      if (destruction) return destruction;
      closed = true;
      retirement.abort(new FsError("EBADF"));
      return destruction = (async () => {
        await Promise.allSettled([...pending]);
        const results = await Promise.allSettled([...files.values()].map(held => core.release(held.ino, held.fh, { discard: true })));
        const failure = results.find(result => result.status === "rejected");
        try { if (failure?.status === "rejected") throw failure.reason; }
        finally {
          let scopeFailed = true;
          try { await finishCleanup(() => owned.destroy(), failure !== undefined); scopeFailed = false; }
          finally { await finishCleanup(destroyStore, failure !== undefined || scopeFailed); }
        }
      })();
    },
  };
  const inspection = fuseAtomicInspections.get(owned);
  if (inspection) fuseAtomicInspections.set(core, inspection);
  registerFuseIdentity(core, (ino, controls) => resolveFuseIdentity(owned, ino, controls));
  core.sameInode = owned.sameInode!;
  inheritFuseRuntimeIdentity(core, owned);
  return core;
}
