import { FsError } from "./contracts/errors.js";
import type { FuseCreatedEntry, FuseFileSystem } from "./contracts/fuse.js";
import { resolveFusePath } from "./fs/fuse-runtime.js";

export interface PagedStorageContext {
  readonly fs: FuseFileSystem;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly signal: AbortSignal;
  /** Cooperative working-byte admission, shared with the caller's operation. */
  readonly memoryBudget?: { reserve(bytes: number): () => void };
  readonly registerCleanup?: (cleanup: () => Promise<void>) => void;
}

/** Per-cache resident byte budget; shared caches apply it across their stores. */
export const defaultStorageCacheBytes = 8 * 1024 * 1024;

const defaultPageBytes = 16 * 1024;
type Page = { bytes: Uint8Array; dirty: boolean };

/** Shares one resident-page limit across stores, retaining each store's caller
 * filesystem and cleanup ownership. Serializes cache users through eviction IO. */
export class PagedStorageCache {
  private readonly pages = new Map<Page, () => Promise<void>>();
  private mostRecent: Page | undefined;
  private active: Promise<unknown> = Promise.resolve();
  private readonly maxPages: number;

  constructor(maxPages?: number, readonly pageBytes = defaultPageBytes) {
    if (!Number.isSafeInteger(pageBytes) || pageBytes < defaultPageBytes || pageBytes > 1024 * 1024 || pageBytes % defaultPageBytes !== 0) throw new RangeError("Invalid storage page size");
    this.maxPages = maxPages === undefined ? Math.floor(defaultStorageCacheBytes / this.pageBytes) : maxPages;
    if (!Number.isSafeInteger(this.maxPages) || this.maxPages < 1) throw new RangeError("Invalid storage page cache size");
  }

  get residentBytes(): number { return this.pages.size * this.pageBytes; }

  run<T>(action: () => Promise<T>): Promise<T> {
    const work = this.active.then(action);
    this.active = work.then(() => undefined, () => undefined);
    return work;
  }

  async acquire(): Promise<Page> {
    if (this.pages.size < this.maxPages) return { bytes: new Uint8Array(this.pageBytes), dirty: false };
    const [page, release] = this.pages.entries().next().value!;
    await release();
    this.forget(page);
    page.bytes.fill(0);
    return page;
  }

  retain(page: Page, release: () => Promise<void>): void {
    this.pages.delete(page);
    this.pages.set(page, release);
    this.mostRecent = page;
  }

  touch(page: Page): void {
    if (page === this.mostRecent) return;
    const release = this.pages.get(page)!;
    this.pages.delete(page);
    this.pages.set(page, release);
    this.mostRecent = page;
  }

  forget(page: Page): void {
    this.pages.delete(page);
    if (page === this.mostRecent) this.mostRecent = undefined;
  }
}

/** A bounded page cache backed only by the caller filesystem. Callers own
 * close() on every outcome. Memory filesystems still retain
 * spilled data in RAM, so large workloads require an external backing provider. */
export class PagedStorage {
  readonly memoryBudget: PagedStorageContext["memoryBudget"];
  private readonly memoryReleases: Array<() => void> = [];
  private pagesAdmitted = false;
  private readonly pages = new Map<number, Page>();
  private readonly pageBytes: number;
  private readonly maxPages: number;
  private readonly controller = new AbortController();
  private readonly signal: AbortSignal;
  private descriptor: (Pick<FuseCreatedEntry, "ino" | "fh"> & { segment: number }) | undefined;
  private readonly segments = new Map<number, { ino: FuseCreatedEntry["ino"]; length: number }>();
  private directory: Awaited<ReturnType<typeof resolveFusePath>> | undefined;
  private readonly segmentPages: number;
  private end = 8; // Zero is the absent-pointer sentinel.
  private active: Promise<unknown> = Promise.resolve();
  private closing: Promise<void> | undefined;

  constructor(private readonly context: PagedStorageContext, maxPages?: number, private readonly cache?: PagedStorageCache) {
    this.memoryBudget = context.memoryBudget;
    this.pageBytes = cache?.pageBytes ?? defaultPageBytes;
    this.segmentPages = Math.floor(defaultStorageCacheBytes / this.pageBytes);
    this.maxPages = maxPages ?? (context.memoryBudget ? 1 : Math.floor(defaultStorageCacheBytes / this.pageBytes));
    if (!Number.isSafeInteger(this.maxPages) || this.maxPages < 1) throw new RangeError("Invalid storage page cache size");
    this.signal = AbortSignal.any([context.signal, this.controller.signal]);
    context.registerCleanup?.(() => this.close());
  }

  allocate(length: number): number {
    this.signal.throwIfAborted();
    if (!Number.isSafeInteger(length) || length < 0 || length > Number.MAX_SAFE_INTEGER - this.end) throw new FsError("EFBIG");
    const offset = this.end;
    this.end += length;
    return offset;
  }

  /** Retain auxiliary index/cache storage until this backing owner closes. */
  retainMemory(bytes: number): void {
    this.signal.throwIfAborted();
    const release = this.memoryBudget?.reserve(bytes);
    if (release) this.memoryReleases.push(release);
  }

  /** Acquire and unlink backing storage before observing a directory snapshot. */
  async prepare(): Promise<void> {
    await this.operation(async () => { if (!this.descriptor) await this.openSegment(0); });
  }

  private operation<T>(action: () => Promise<T>): Promise<T> {
    this.signal.throwIfAborted();
    const execute = () => {
      this.signal.throwIfAborted();
      return action();
    };
    const work = this.active.then(() => this.cache ? this.cache.run(execute) : execute());
    this.active = work.then(() => undefined, () => undefined);
    return work;
  }

  private async openSegment(segment: number): Promise<NonNullable<PagedStorage["descriptor"]>> {
    if (this.descriptor?.segment === segment) return this.descriptor;
    const { fs, cwd, env } = this.context;
    if (!fs.createAnonymous || !fs.write) throw new FsError("ENOTSUP", { message: "spill storage requires anonymous retained files" });
    // Retained inode references keep closed anonymous segments alive. Only one
    // handle stays open, regardless of the number of intermediate pixel planes.
    if (this.descriptor) {
      await fs.release(this.descriptor.ino, this.descriptor.fh);
      this.descriptor = undefined;
    }
    const stored = this.segments.get(segment);
    if (stored) {
      const fh = await fs.open(stored.ino, { access: "readwrite", signal: this.signal });
      this.descriptor = { ino: stored.ino, fh, segment };
    } else {
      if (!this.directory) {
        const selected = env.TMPDIR || cwd;
        const directory = selected.startsWith("/") ? selected : `${cwd}/${selected}`;
        this.directory = await resolveFusePath(fs, directory, { signal: this.signal });
        if (this.directory.attr.type !== "directory") throw new FsError("ENOTDIR", { path: directory });
      }
      this.signal.throwIfAborted();
      const release = this.memoryBudget?.reserve(128);
      try {
        const entry = await fs.createAnonymous(this.directory.ino, 0o600, { signal: this.signal });
        this.segments.set(segment, { ino: entry.ino, length: 0 });
        this.descriptor = { ino: entry.ino, fh: entry.fh, segment };
        if (release) this.memoryReleases.push(release);
      } catch (error) { release?.(); throw error; }
    }
    this.signal.throwIfAborted();
    return this.descriptor;
  }

  private async flush(number: number, page: Page): Promise<void> {
    if (!page.dirty) return;
    const segment = Math.floor(number / this.segmentPages);
    const descriptor = await this.openSegment(segment);
    const position = number % this.segmentPages * this.pageBytes;
    let offset = 0;
    while (offset < this.pageBytes) {
      this.signal.throwIfAborted();
      const count = await this.context.fs.write!(descriptor.ino, descriptor.fh, BigInt(position + offset), page.bytes.subarray(offset), { signal: this.signal });
      this.signal.throwIfAborted();
      if (!Number.isSafeInteger(count) || count <= 0 || count > this.pageBytes - offset) throw new FsError("EIO");
      offset += count;
    }
    const stored = this.segments.get(segment)!;
    stored.length = Math.max(stored.length, position + this.pageBytes);
    page.dirty = false;
  }

  private page(number: number): Page | Promise<Page> {
    this.signal.throwIfAborted();
    const cached = this.pages.get(number);
    if (cached) {
      this.pages.delete(number);
      this.pages.set(number, cached);
      this.cache?.touch(cached);
      return cached;
    }
    return this.loadPage(number);
  }

  private async loadPage(number: number): Promise<Page> {
    if (!this.pagesAdmitted) {
      this.retainMemory(this.maxPages * this.pageBytes);
      this.pagesAdmitted = true;
    }
    let reusable: Page | undefined;
    if (this.pages.size === this.maxPages) {
      const [oldNumber, oldPage] = this.pages.entries().next().value!;
      await this.flush(oldNumber, oldPage);
      this.pages.delete(oldNumber);
      this.cache?.forget(oldPage);
      reusable = oldPage;
    }
    // Flush owns the bytes until its awaited write completes. Reuse only then;
    // zero new/unwritten ranges so the previous page cannot leak into them.
    const page: Page = reusable ?? (this.cache ? await this.cache.acquire() : { bytes: new Uint8Array(this.pageBytes), dirty: false });
    // Shared eviction may await IO owned by a different, still-live signal.
    this.signal.throwIfAborted();
    if (reusable) page.bytes.fill(0);
    const segment = Math.floor(number / this.segmentPages);
    const position = number % this.segmentPages * this.pageBytes;
    if (position < (this.segments.get(segment)?.length ?? 0)) {
      const descriptor = await this.openSegment(segment);
      let offset = 0;
      while (offset < this.pageBytes) {
        const release = this.memoryBudget?.reserve(this.pageBytes - offset);
        try {
        const bytes = await this.context.fs.read(descriptor.ino, descriptor.fh,
          BigInt(position + offset), this.pageBytes - offset, { signal: this.signal });
        this.signal.throwIfAborted();
        if (!(bytes instanceof Uint8Array) || bytes.length <= 0 || bytes.length > this.pageBytes - offset) throw new FsError("EIO");
        page.bytes.set(bytes, offset);
        offset += bytes.length;
        } finally { release?.(); }
      }
    }
    this.pages.set(number, page);
    this.cache?.retain(page, async () => {
      try {
        this.signal.throwIfAborted();
        await this.flush(number, page);
      } catch (error) {
        // close() retires this owner's data, but must not cancel the requester.
        // Preserve backing faults and external cancellation reasons unchanged.
        if (!this.controller.signal.aborted || error !== this.controller.signal.reason) throw error;
      }
      this.pages.delete(number);
    });
    return page;
  }

  write(position: number, bytes: Uint8Array): Promise<void> {
    if (!Number.isSafeInteger(position) || position < 8 || position + bytes.length > this.end) throw new RangeError("Invalid paged storage range");
    return this.operation(async () => {
      for (let offset = 0; offset < bytes.length;) {
        const target = position + offset;
        const resident = this.page(Math.floor(target / this.pageBytes));
        const page = resident instanceof Promise ? await resident : resident;
        const count = Math.min(bytes.length - offset, this.pageBytes - target % this.pageBytes);
        page.bytes.set(count === bytes.length ? bytes : bytes.subarray(offset, offset + count), target % this.pageBytes);
        page.dirty = true;
        offset += count;
      }
    });
  }

  async append(bytes: Uint8Array): Promise<number> {
    const position = this.allocate(bytes.length);
    await this.write(position, bytes);
    return position;
  }

  read(position: number, length: number): Promise<Uint8Array> {
    if (!Number.isSafeInteger(position) || position < 8 || !Number.isSafeInteger(length) || length < 0 || length > defaultPageBytes || position + length > this.end) throw new RangeError("Invalid paged storage range");
    return this.operation(async () => {
      const release = this.memoryBudget?.reserve(length);
      try {
      const offset = position % this.pageBytes;
      if (length > 0 && offset + length <= this.pageBytes) {
        const resident = this.page(Math.floor(position / this.pageBytes));
        const page = resident instanceof Promise ? await resident : resident;
        // Return owned bytes directly, without an intermediate view and copy.
        return page.bytes.slice(offset, offset + length);
      }
      const bytes = new Uint8Array(length);
      for (let offset = 0; offset < length;) {
        const source = position + offset;
        const resident = this.page(Math.floor(source / this.pageBytes));
        const page = resident instanceof Promise ? await resident : resident;
        const count = Math.min(length - offset, this.pageBytes - source % this.pageBytes);
        bytes.set(page.bytes.subarray(source % this.pageBytes, source % this.pageBytes + count), offset);
        offset += count;
      }
      return bytes;
      } finally { release?.(); }
    });
  }

  close(): Promise<void> {
    this.controller.abort(new FsError("ECANCELED"));
    return this.closing ??= (async () => {
      await this.active.catch(() => {});
      const retire = async () => {
        for (const page of this.pages.values()) this.cache?.forget(page);
        this.pages.clear();
        for (const release of this.memoryReleases) release();
        this.memoryReleases.length = 0;
        const descriptor = this.descriptor;
        this.descriptor = undefined;
        const released = await Promise.allSettled(descriptor ? [this.context.fs.release(descriptor.ino, descriptor.fh)] : []);
        const retired = await Promise.allSettled([...this.segments.values()].map(entry => this.context.fs.forget(entry.ino, 1)));
        this.segments.clear();
        const directory = this.directory;
        this.directory = undefined;
        const forgotten = await Promise.allSettled(directory ? [directory.forget()] : []);
        const failed = [...released, ...retired, ...forgotten].find(result => result.status === "rejected");
        if (failed?.status === "rejected") throw failed.reason;
      };
      await (this.cache ? this.cache.run(retire) : retire());
    })();
  }
}

// Internal slots hold safe-integer addresses; their high bit marks a full key/value record.
// Shift-zero slots instead hold value + 1 and may use every bit.
const integerTableSingleton = 1n << 63n;

/** Bounded-depth radix index with compact leaves for isolated 64-bit keys. */
export class IntegerTable {
  private admitted = false;
  private readonly maxEntries: number;
  private root = 0;
  private revision = 0;
  private readonly branches = new Map<bigint, number>();
  private readonly cache = new Map<bigint, { value: bigint; dirty: boolean }>();
  constructor(private readonly storage: Pick<PagedStorage, "allocate" | "read" | "write"> & Partial<Pick<PagedStorage, "memoryBudget" | "retainMemory">>, maxEntries?: number) {
    this.maxEntries = maxEntries ?? (storage.memoryBudget ? 1 : 4096);
    if (!Number.isSafeInteger(this.maxEntries) || this.maxEntries < 1) throw new RangeError("Invalid integer table cache size");
  }

  private admit(): void {
    if (this.admitted) return;
    // Cache and branch records plus the fixed radix traversal and output batch.
    this.storage.retainMemory?.(this.maxEntries * 128 + 12288);
    this.admitted = true;
  }

  private async retain(key: bigint, value: bigint, dirty: boolean): Promise<void> {
    if (this.cache.size === this.maxEntries && !this.cache.has(key)) {
      const [oldKey, old] = this.cache.entries().next().value!;
      // Flush the bounded dirty window together, before the caller touches other
      // stored data. One dirty leaf per insertion otherwise thrashes a page cache.
      if (old.dirty) for (const [pendingKey, entry] of this.cache) if (entry.dirty) {
        await this.persist(pendingKey, entry.value, key); entry.dirty = false;
      }
      this.cache.delete(oldKey);
    }
    this.cache.delete(key);
    this.cache.set(key, { value, dirty });
  }

  async get(key: bigint): Promise<bigint | undefined> {
    this.admit();
    const cached = this.cache.get(key);
    if (cached) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached.value;
    }
    const value = await this.lookup(key);
    if (value !== undefined) await this.retain(key, value, false);
    return value;
  }

  async set(key: bigint, value: bigint): Promise<void> {
    this.admit();
    if (key < 0n || key > 0xffffffffffffffffn || value < 0n || value >= 0xffffffffffffffffn) throw new RangeError("Invalid storage integer table value");
    this.revision++;
    await this.retain(key, value, true);
  }

  /** Ordered replay with a fixed 16-level radix stack (at most 2 KiB of
   * owned node bytes) and 128 output records. Batches avoid alternating sparse
   * index reads with consumer writes on every record. Mutation is not permitted. */
  async *entries(start = 0n, end = 0x10000000000000000n): AsyncGenerator<readonly [bigint, bigint]> {
    this.admit();
    if (start < 0n || start > end || end > 0x10000000000000000n) throw new RangeError("Invalid integer table range");
    if (start === end) return;
    const revision = this.revision;
    const check = () => { if (revision !== this.revision) throw new Error("Integer table changed during iteration"); };
    for (const [key, entry] of this.cache) if (entry.dirty) {
      check(); await this.persist(key, entry.value); check(); entry.dirty = false;
    }
    const storage = this.storage;
    async function* visit(position: number, shift: bigint, prefix: bigint): AsyncGenerator<readonly [bigint, bigint]> {
      check();
      if (!position) return;
      const bytes = new Uint8Array(await storage.read(position, 128));
      check();
      if (bytes.length !== 128) throw new RangeError("Truncated integer table node");
      const node = new DataView(bytes.buffer);
      for (let slot = 0; slot < 16; slot++) {
        check(); const value = node.getBigUint64(slot * 8, true);
        if (!value) continue;
        const key = prefix | BigInt(slot) << shift;
        if (key >= end || key + (1n << shift) <= start) continue;
        if (shift === 0n) yield [key, value - 1n];
        else if (value & integerTableSingleton) {
          const bytes = await storage.read(Number(value ^ integerTableSingleton), 16);
          check();
          const pair = new DataView(bytes.buffer, bytes.byteOffset, 16);
          const key = pair.getBigUint64(0, true);
          if (key >= start && key < end) yield [key, pair.getBigUint64(8, true)];
        } else yield* visit(Number(value), shift - 4n, key);
      }
    }
    const batch: (readonly [bigint, bigint])[] = [];
    for await (const entry of visit(this.root, 60n, 0n)) {
      batch.push(entry);
      if (batch.length === 128) {
        for (const entry of batch) { check(); yield entry; }
        batch.length = 0;
      }
    }
    for (const entry of batch) { check(); yield entry; }
    check();
  }

  /** Hot radix paths must not evict dirty leaf pages in a one-page backend. */
  private branch(key: bigint, shift: bigint, position?: number): number | undefined {
    const prefix = key >> shift | 1n << (64n - shift);
    const value = position ?? this.branches.get(prefix);
    if (value !== undefined) {
      this.branches.delete(prefix); this.branches.set(prefix, value);
      if (this.branches.size > 128) this.branches.delete(this.branches.keys().next().value!);
    }
    return value;
  }

  private async lookup(key: bigint): Promise<bigint | undefined> {
    let node = this.root;
    for (let shift = 60n; shift >= 0n; shift -= 4n) {
      if (!node) return undefined;
      const cached = shift === 0n ? undefined : this.branch(key, shift);
      if (cached !== undefined) { node = cached; continue; }
      const slot = node + Number((key >> shift) & 15n) * 8;
      const bytes = await this.storage.read(slot, 8);
      const value = new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0, true);
      if (shift === 0n) return value === 0n ? undefined : value - 1n;
      if (value & integerTableSingleton) {
        const bytes = await this.storage.read(Number(value ^ integerTableSingleton), 16);
        const pair = new DataView(bytes.buffer, bytes.byteOffset, 16);
        return key === pair.getBigUint64(0, true) ? pair.getBigUint64(8, true) : undefined;
      }
      node = Number(value);
      if (node) this.branch(key, shift, node);
    }
    return undefined;
  }

  private async persist(key: bigint, value: bigint, incomingKey?: bigint): Promise<void> {
    if (!this.root) this.root = this.storage.allocate(128);
    let node = this.root;
    for (let shift = 60n; shift >= 0n; shift -= 4n) {
      const cached = shift === 0n ? undefined : this.branch(key, shift);
      if (cached !== undefined) { node = cached; continue; }
      const slot = node + Number((key >> shift) & 15n) * 8;
      const bytes = await this.storage.read(slot, 8);
      const view = new DataView(bytes.buffer, bytes.byteOffset, 8);
      if (shift === 0n) {
        view.setBigUint64(0, value + 1n, true);
        await this.storage.write(slot, bytes);
        return;
      }
      const pointer = view.getBigUint64(0, true);
      let child: number;
      // A pending adjacent key needs the same dense leaf. Include the incoming
      // key, which is not yet cached during one-entry eviction.
      if (!pointer && (incomingKey === (key ^ 1n) || this.cache.has(key ^ 1n))) {
        child = this.storage.allocate(128);
        view.setBigUint64(0, BigInt(child), true);
        await this.storage.write(slot, bytes);
      } else if (!pointer) {
        const pair = new DataView(new ArrayBuffer(16));
        pair.setBigUint64(0, key, true); pair.setBigUint64(8, value, true);
        const address = this.storage.allocate(16);
        await this.storage.write(address, new Uint8Array(pair.buffer));
        const link = new DataView(new ArrayBuffer(8));
        link.setBigUint64(0, integerTableSingleton | BigInt(address), true);
        await this.storage.write(slot, new Uint8Array(link.buffer));
        return;
      } else if (pointer & integerTableSingleton) {
        const address = Number(pointer ^ integerTableSingleton);
        const bytes = await this.storage.read(address, 16);
        const pair = new DataView(bytes.buffer, bytes.byteOffset, 16);
        const previousKey = pair.getBigUint64(0, true), previousValue = pair.getBigUint64(8, true);
        // Reads may borrow a reusable buffer. Own the link across subsequent IO.
        const link = new DataView(new ArrayBuffer(8));
        if (previousKey === key) {
          link.setBigUint64(0, value, true);
          await this.storage.write(address + 8, new Uint8Array(link.buffer));
          return;
        }
        child = this.storage.allocate(128);
        // Preserve the old key before publishing the branch, including when a
        // later write fails. Split another level only if the keys still collide.
        link.setBigUint64(0, shift === 4n ? previousValue + 1n : pointer, true);
        await this.storage.write(child + Number(previousKey >> (shift - 4n) & 15n) * 8, new Uint8Array(link.buffer));
        link.setBigUint64(0, BigInt(child), true);
        await this.storage.write(slot, new Uint8Array(link.buffer));
      } else child = Number(pointer);
      node = child;
      this.branch(key, shift, child);
    }
  }
}
