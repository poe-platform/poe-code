import { isFsError, openFuseFile, resolveFusePath, realpathFusePath, type FusePath, type FuseEntry, type FuseCreatedEntry, type FuseAttributes, type ResolvedFusePath, type FuseStat, type FuseRevision } from "@poe-code/safe-fs/runtime-core";
import { readBytes, type ByteSource, type CommandContext } from "safe-bash-contracts";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output";
import { admitArchiveInput, archiveStorageContext, fail, type ArchiveLimits } from "safe-bash-io-engine/commands/archive/internal";
import type { ZipReadSource } from "./ranges.js";

/** Compare inode metadata after the backend validates the original revision receipt. */
export function unchangedZipSource(before: FuseEntry, after: FuseEntry): boolean {
  const left = before.attr, right = after.attr;
  return before.ino === after.ino && left.type === right.type && left.size === right.size && left.mode === right.mode
    && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs && left.nlink === right.nlink;
}

export async function safeZipFile(scope: ZipScope, _path: string, entry: FuseEntry, allowHardlinked = false): Promise<boolean> {
  scope.context.signal.throwIfAborted();
  return entry.attr.type === "file" && (entry.attr.nlink === 1n || allowHardlinked && entry.attr.nlink !== undefined && entry.attr.nlink > 1n
    && entry.attr.preserveIdentityPublication === true && !!scope.context.fs.publish);
}

export class ZipScope {
  readonly context: CommandContext;
  private readonly controller = new AbortController();
  private readonly pending = new Set<Promise<unknown>>();
  private readonly readers = new Set<() => Promise<void>>();
  private readonly references = new Map<FuseEntry, () => Promise<void>>();
  private readonly closedReason = new Error("ZIP command is closed");
  private drain: Promise<void> | undefined;
  private inputDrain: Promise<void> | undefined;
  private work = 0;
  private stdinSource: ByteSource | undefined;
  constructor(private readonly original: CommandContext, readonly limits: ArchiveLimits) {
    this.context = Object.create(Object.getPrototypeOf(original), {
      ...Object.getOwnPropertyDescriptors(original),
      signal: { value: AbortSignal.any([original.signal, this.controller.signal]), enumerable: true },
    }) as CommandContext;
    original.registerCleanup?.(this.close);
  }
  readonly close = (): Promise<void> => {
    if (!this.drain) {
      this.controller.abort(this.original.signal.aborted ? this.original.signal.reason : this.closedReason);
      this.drain = Promise.resolve().then(async () => {
        while (this.pending.size) await Promise.allSettled([...this.pending]);
        const inputs = await Promise.allSettled([this.closeInputs()]);
        const results = [...inputs, ...await Promise.allSettled([...this.references.values()].map(close => close()))];
        this.references.clear();
        const errors = results.filter(result => result.status === "rejected").map(result => result.reason);
        if (errors.length === 1) throw errors[0];
        if (errors.length) throw new AggregateError(errors, "ZIP cleanup failed");
      });
    }
    return this.drain;
  };
  retain(close: () => Promise<void>): void {
    if (this.inputDrain) fail("ZIP inputs are closed");
    this.readers.add(close);
  }
  async forget(entry: FuseEntry): Promise<void> {
    const forget = this.references.get(entry);
    this.references.delete(entry);
    await forget?.();
  }
  closeInputs(): Promise<void> {
    return this.inputDrain ??= Promise.allSettled([...this.readers].map(close => close())).then(results => {
      const failures = results.filter(result => result.status === "rejected").map(result => result.reason);
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw new AggregateError(failures, "ZIP reader cleanup failed");
    });
  }
  async operation<Value>(action: () => Value | PromiseLike<Value>): Promise<Value> {
    this.context.signal.throwIfAborted();
    if (++this.work > this.limits.maxPatternSteps) fail("filesystem work limit exceeded");
    const pending = Promise.resolve().then(() => { this.context.signal.throwIfAborted(); return action(); });
    this.pending.add(pending);
    try { const value = await pending; this.context.signal.throwIfAborted(); return value; }
    finally { this.pending.delete(pending); }
  }
  async stat(path: FusePath, followFinal = false): Promise<ResolvedFusePath | undefined> {
    try {
      return await this.operation(async () => {
        const entry = await resolveFusePath(this.context.fs, path, { signal: this.context.signal, followFinal });
        this.references.set(entry, entry.forget);
        return entry;
      });
    } catch (error) {
      this.context.signal.throwIfAborted();
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return undefined;
      throw error;
    }
  }
  get stdin(): ByteSource { return this.stdinSource ??= this.source(this.original.stdin); }
  source(source: ByteSource, controller?: AbortController): ByteSource {
    if (this.inputDrain) fail("ZIP inputs are closed");
    const iterator = source[Symbol.asyncIterator]();
    let closing: Promise<void> | undefined;
    const close = (): Promise<void> => closing ??= (async () => {
      controller?.abort(this.closedReason);
      try { await iterator.return?.(); } finally { this.readers.delete(close); }
    })();
    this.readers.add(close);
    return { [Symbol.asyncIterator]: () => ({
      next: () => this.operation(async () => {
        const result = await iterator.next();
        if (result.done) this.readers.delete(close);
        return result;
      }),
      async return() { await close(); return { done: true as const, value: undefined }; },
    }) };
  }
  async *input(path: FusePath, fifo = false, expected?: FuseEntry): ByteSource {
    const { fs } = this.context;
    const controller = new AbortController();
    const signal = AbortSignal.any([this.context.signal, controller.signal]);
    const entry = expected ?? await this.stat(path, true);
    if (!entry) fail(`ZIP missing input: ${path}`);
    const revision = expected?.attr.revision;
    let fh: Awaited<ReturnType<typeof fs.open>> | undefined;
    let acquisition: Promise<void> | undefined;
    let reading: Promise<unknown> | undefined;
    let closing: Promise<void> | undefined;
    const close = (): Promise<void> => closing ??= (async () => {
      controller.abort(this.closedReason);
      await acquisition?.catch(() => {}); await reading?.catch(() => {});
      try { if (fh !== undefined) await fs.release(entry.ino, fh); }
      finally { this.readers.delete(close); if (!expected) await this.forget(entry); }
    })();
    this.retain(close);
    try {
      await (acquisition = this.operation(async () => {
        fh = await fs.open(entry.ino, { signal, access: "read", ...(fifo ? { special: "fifo" as const } : {}) });
      }));
      const stat = await (reading = this.operation(() => fs.getattr(entry.ino, fh, { signal, ...(revision ? { expected: revision } : {}) })));
      if (expected && !unchangedZipSource(expected, { ino: entry.ino, attr: stat })) fail(`source changed while opening: ${path}`);
      let position = 0n;
      while (fifo || position < stat.size) {
        const maximum = fifo ? this.limits.chunkSize : Number(BigInt(this.limits.chunkSize) < stat.size - position ? BigInt(this.limits.chunkSize) : stat.size - position);
        const bytes = await (reading = this.operation(() => fs.read(entry.ino, fh!, position, maximum, { signal })));
        if (!(bytes instanceof Uint8Array) || bytes.length > maximum || !fifo && !bytes.length) fail(`source changed while reading: ${path}`);
        if (!bytes.length) break;
        position += BigInt(bytes.length);
        yield bytes;
      }
      if (expected) {
        const attr = await (reading = this.operation(() => fs.getattr(entry.ino, fh, { signal, ...(revision ? { expected: revision } : {}) })));
        if (!unchangedZipSource(expected, { ino: entry.ino, attr })) fail(`source changed while reading: ${path}`);
      }
    } catch (error) {
      signal.throwIfAborted();
      if (isFsError(error, "EAGAIN")) fail(`source changed while reading: ${path}`);
      throw error;
    } finally { await close(); }
  }
}

export interface ZipPublication {
  readonly output: string;
  readonly parent: string;
  readonly parentName: string;
  readonly existing: FuseEntry | undefined;
  readonly parentStat: FuseEntry;
  readonly bytes?: Uint8Array;
  readonly source?: ByteSource;
  readonly mtimeMs?: number;
  readonly stagingName?: string;
  readonly stagingParent?: string;
  readonly stagingParentStat?: FuseEntry;
  readonly validate?: (file: ZipSpool) => Promise<void>;
}

export interface ZipStaging {
  readonly parent: string;
  readonly parentStat: FuseEntry;
  readonly existing?: FuseEntry | undefined;
  readonly bytes?: Uint8Array;
  readonly source?: ByteSource;
  readonly mtimeMs?: number;
}

export interface ZipSpool {
  readonly source: ZipReadSource;
  readonly stat: FuseEntry;
  getattr(signal: AbortSignal, expected?: FuseRevision): Promise<FuseStat>;
  stream(): ByteSource;
  close(): Promise<void>;
}

export async function stageZip(scope: ZipScope, prepared: ZipStaging, consume: (staging: ZipSpool) => Promise<void>): Promise<void> {
  const input = prepared.source ?? (async function* () { yield prepared.bytes ?? new Uint8Array(); })();
  const source = prepared.source ? (async function* () {
    for await (const bytes of readBytes(input, scope.context.signal)) {
      await writeFileOutput(scope.context, bytes, async () => {});
      yield bytes;
    }
  })() : input;
  const file = await spoolZipSource(scope, prepared.parent, source, scope.limits.maxArchiveBytes, {
    ...(prepared.existing?.attr.mode === undefined ? {} : { mode: prepared.existing.attr.mode & 0o7777 }),
    ...(prepared.mtimeMs === undefined ? {} : { mtimeNs: BigInt(Math.round(prepared.mtimeMs * 1e6)), atimeNs: BigInt(Math.round(prepared.mtimeMs * 1e6)) }),
  });
  try { await consume(file); } finally { await file.close(); }
}

export async function publishZip(scope: ZipScope, prepared: ZipPublication): Promise<void> {
  const { fs, signal } = scope.context;
  if (!fs.publish) fail("ZIP publication requires atomic inode publication");
  if (prepared.existing && !prepared.existing.attr.revision) fail("ZIP publication requires a revision receipt");
  if (prepared.existing && (prepared.existing.attr.nlink ?? 1n) > 1n && prepared.existing.attr.preserveIdentityPublication !== true) {
    fail("ZIP hardlink update requires identity-preserving publication");
  }
  const commit = async (source: ByteSource): Promise<void> => {
    if (prepared.stagingName !== undefined && await realpathFusePath(fs, prepared.stagingName, { signal }) !== prepared.stagingParent) fail("ZIP temporary path changed before publication");
    const parent = await resolveFusePath(fs, prepared.parentName, { signal });
    try {
      if (parent.ino !== prepared.parentStat.ino) fail("archive parent changed before publication");
      let receipt: FuseEntry | undefined;
      let consumed = false;
      const publication = (async function* () {
        yield* source;
        consumed = true;
      })();
      try { await scope.operation(async () => { receipt = await fs.publish!(parent.ino, new TextEncoder().encode(prepared.output.slice(prepared.output.lastIndexOf("/") + 1)), publication, {
        signal, ancestors: parent.ancestors, expected: prepared.existing?.attr.revision ?? null,
        maxBytes: scope.limits.maxArchiveBytes,
        ...(prepared.existing?.attr.mode === undefined ? {} : { mode: prepared.existing.attr.mode & 0o7777 }),
        ...(prepared.mtimeMs === undefined ? {} : { atimeNs: BigInt(Math.round(prepared.mtimeMs * 1e6)), mtimeNs: BigInt(Math.round(prepared.mtimeMs * 1e6)) }),
        ...(prepared.existing && (prepared.existing.attr.nlink ?? 1n) > 1n ? { preserveIdentity: true } : {}),
      });
        if (!consumed) fail("ZIP publication did not consume the archive");
      }); }
      finally { if (receipt) await fs.forget(receipt.ino, 1); }
    } finally { await parent.forget(); }
  };
  // Where anonymous scratch is available, finish lazy encoder writes before
  // publish holds the quota mutation queue. Backends without scratch stream
  // directly to atomic publication unless validation or explicit staging needs it.
  if (prepared.source && prepared.parentStat.attr.anonymousFiles === true || prepared.validate || prepared.stagingParent) {
    await stageZip(scope, { ...prepared, parent: prepared.stagingParent ?? prepared.parent,
      parentStat: prepared.stagingParentStat ?? prepared.parentStat }, async file => {
      await prepared.validate?.(file);
      await commit(file.stream());
    });
  } else {
    const input = prepared.source ?? (async function* () { yield prepared.bytes ?? new Uint8Array(); })();
    await commit((async function* () {
      for await (const bytes of input) {
        await writeFileOutput(scope.context, bytes, async () => {});
        yield bytes;
      }
    })());
  }
}

/** Retain one archive object, validating its version around every range read. */
export async function openZipSource(scope: Pick<ZipScope, "context" | "limits" | "operation">, path: string, maximum = scope.limits.maxArchiveBytes): Promise<{ source: ZipReadSource; stat: FuseEntry; close(): Promise<void> }> {
  const { fs, signal } = archiveStorageContext(scope.context);
  let file: Awaited<ReturnType<typeof openFuseFile>> | undefined;
  let acquisition: Promise<void> | undefined;
  const pending = new Set<Promise<unknown>>();
  let closed: Promise<void> | undefined;
  let spooling: Promise<ZipSpool> | undefined;
  let spool: ZipSpool | undefined;
  const close = (): Promise<void> => closed ??= Promise.resolve().then(async () => {
    await acquisition?.catch(() => {});
    await spooling?.catch(() => {});
    await Promise.allSettled([...pending]);
    try { await spool?.close(); } finally { await file?.release(); }
  });
  scope.context.registerCleanup?.(close);
  try {
    await (acquisition = scope.operation(async () => { file = await openFuseFile(fs, path, { flag: "r", signal }); }));
    const attr = await scope.operation(() => fs.getattr(file!.ino, file!.fh, { signal }));
    if (attr.type !== "file" || attr.size < 0n || attr.size > BigInt(Number.MAX_SAFE_INTEGER)
      || maximum !== Infinity && attr.size > BigInt(maximum)) fail("ZIP invalid retained archive");
    const revision = attr.revision;
    if (!revision) fail("ZIP retained archive revision unavailable");
    const stat: FuseEntry = { ino: file!.ino, attr };
    const size = Number(attr.size);
    let info;
    try { info = await scope.operation(() => fs.fileInfo?.(file!.ino, file!.fh, { signal })); }
    catch (error) { if (!isFsError(error, "ENOTSUP")) throw error; }
    if (info?.seekable !== true) {
      const stream = (async function* () {
        let position = 0;
        for (;;) {
          if (closed) fail("ZIP retained archive is closed");
          const bytes = await scope.operation(() => fs.read(file!.ino, file!.fh, BigInt(position), Math.min(scope.limits.chunkSize, scope.limits.maxInputMemoryBytes), { signal }));
          if (!(bytes instanceof Uint8Array) || bytes.length > scope.limits.chunkSize) fail("ZIP invalid archive stream");
          if (bytes.buffer.byteLength > scope.limits.maxInputMemoryBytes) fail("ZIP input memory budget exceeded");
          admitArchiveInput(scope.context, bytes.length);
          if (bytes.length > maximum - position) fail("archive byte limit exceeded");
          if (!bytes.length) break;
          position += bytes.length;
          yield bytes;
        }
      })();
      spool = await (spooling = spoolZipSource(scope, scope.context.cwd, stream, maximum));
      return { source: spool.source, stat, close };
    }
    admitArchiveInput(scope.context, size);
    const source: ZipReadSource = { size, async read(offset, length) {
      if (closed) fail("ZIP retained archive is closed");
      const operation = scope.operation(async () => {
        if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset > size || length > size - offset) fail("ZIP invalid archive range");
        const before = await fs.getattr(file!.ino, file!.fh, { signal, expected: revision });
        if (!unchangedZipSource(stat, { ino: file!.ino, attr: before })) fail("ZIP archive changed while reading");
        const bytes = await fs.read(file!.ino, file!.fh, BigInt(offset), Math.min(length, scope.limits.chunkSize, scope.limits.maxInputMemoryBytes), { signal });
        if (!(bytes instanceof Uint8Array) || bytes.length > length) fail("ZIP invalid archive range");
        if (bytes.buffer.byteLength > scope.limits.maxInputMemoryBytes) fail("ZIP input memory budget exceeded");
        const after = await fs.getattr(file!.ino, file!.fh, { signal, expected: revision });
        if (!unchangedZipSource(stat, { ino: file!.ino, attr: after })) fail("ZIP archive changed while reading");
        return bytes;
      });
      pending.add(operation);
      try { return await operation; }
      catch (error) { signal.throwIfAborted(); if (isFsError(error, "EAGAIN")) fail("ZIP archive changed while reading"); throw error; }
      finally { pending.delete(operation); }
    } };
    return { source, stat, close };
  } catch (error) { await close(); throw error; }
}

const spoolOwners = new WeakMap<CommandContext, { active: Set<() => Promise<void>>; closing?: Promise<void> }>();

function retainSpool(context: CommandContext, cleanup: () => Promise<void>): () => void {
  let owner = spoolOwners.get(context);
  if (!owner) {
    const created: { active: Set<() => Promise<void>>; closing?: Promise<void> } = { active: new Set() };
    spoolOwners.set(context, created);
    context.registerCleanup?.(() => created.closing ??= Promise.resolve().then(async () => {
      const results = await Promise.allSettled([...created.active].map(close => close()));
      const failures = results.filter(result => result.status === "rejected").map(result => result.reason);
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw new AggregateError(failures, "ZIP spool cleanup failed");
    }));
    owner = created;
  }
  if (owner.closing) fail("ZIP spool owner is closed");
  owner.active.add(cleanup);
  return () => { owner.active.delete(cleanup); };
}


/** Consume a stream into one anonymous retained file before exposing range reads. */
export async function spoolZipSource(scope: Pick<ZipScope, "context" | "limits" | "operation">, parentPath: string, source: ByteSource, maximum: number, metadata: FuseAttributes = {}): Promise<ZipSpool> {
  const { fs } = archiveStorageContext(scope.context);
  const controller = new AbortController();
  const signal = AbortSignal.any([scope.context.signal, controller.signal]);
  let file: FuseCreatedEntry | undefined;
  const pending = new Set<Promise<unknown>>();
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    controller.abort(new Error("ZIP spool is closed"));
    return closing ??= Promise.resolve().then(async () => {
    await work?.catch(() => {});
    await Promise.allSettled([...pending]);
    try {
      if (file) {
        try { await fs.release(file.ino, file.fh); }
        finally { await fs.forget(file.ino, 1); }
      }
    } finally { releaseOwnership(); }
    });
  };
  const releaseOwnership = retainSpool(scope.context, close);
  const run = async <T>(action: () => Promise<T>): Promise<T> => {
    signal.throwIfAborted();
    const task = scope.operation(action);
    pending.add(task);
    try { return await task; } finally { pending.delete(task); }
  };
  const work: Promise<ZipSpool> = (async () => {
    if (!fs.createAnonymous || !fs.write) fail("ZIP spool requires anonymous retained files");
    const parent = await resolveFusePath(fs, parentPath, { signal });
    try { file = await fs.createAnonymous(parent.ino, metadata.mode ?? 0o600, { signal }); }
    finally { await parent.forget(); }
    let size = 0;
    for await (const chunk of readBytes(source)) {
      signal.throwIfAborted();
      if (chunk.length > maximum - size) fail("ZIP spool byte limit exceeded");
      for (let offset = 0; offset < chunk.length;) {
        const bytes = chunk.subarray(offset, offset + scope.limits.chunkSize);
        const count = await run(() => fs.write!(file!.ino, file!.fh, BigInt(size + offset), bytes, { signal }));
        if (!Number.isSafeInteger(count) || count <= 0 || count > bytes.length) fail("ZIP invalid spool write");
        offset += count;
      }
      size += chunk.length;
    }
    if (Object.keys(metadata).length) {
      if (!fs.setattr) fail("ZIP staged metadata unavailable");
      await run(() => fs.setattr!(file!.ino, metadata, file!.fh, { signal }));
    }
    await run(async () => { await fs.flush?.(file!.ino, file!.fh, { signal }); });
    const attr = await run(() => fs.getattr(file!.ino, file!.fh, { signal }));
    if (attr.type !== "file" || attr.size !== BigInt(size)) fail("ZIP invalid spool size");
    const revision = attr.revision;
    if (!revision) fail("ZIP spool revision unavailable");
    const ranges: ZipReadSource = { size, read(offset, length) {
      if (closing) fail("ZIP spool is closed");
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset > size || length > size - offset) fail("ZIP invalid spool range");
      return run(async () => {
        const before = await fs.getattr(file!.ino, file!.fh, { signal, expected: revision });
        if (!unchangedZipSource({ ino: file!.ino, attr }, { ino: file!.ino, attr: before })) fail("ZIP spool changed after sealing");
        const bytes = await fs.read(file!.ino, file!.fh, BigInt(offset), Math.min(length, scope.limits.chunkSize), { signal });
        const after = await fs.getattr(file!.ino, file!.fh, { signal, expected: revision });
        if (!unchangedZipSource({ ino: file!.ino, attr }, { ino: file!.ino, attr: after })) fail("ZIP spool changed after sealing");
        if (!(bytes instanceof Uint8Array) || bytes.length > length) fail("ZIP invalid spool range");
        return bytes;
      }).catch(error => { signal.throwIfAborted(); if (isFsError(error, "EAGAIN")) fail("ZIP spool changed after sealing"); throw error; });
    } };
    return { source: ranges, stat: { ino: file!.ino, attr }, close,
      getattr(caller, expected = revision) {
        if (closing) fail("ZIP spool is closed");
        return run(async () => {
          const combined = AbortSignal.any([signal, caller]);
          combined.throwIfAborted();
          const current = await fs.getattr(file!.ino, file!.fh, { signal: combined, expected });
          combined.throwIfAborted();
          if (!unchangedZipSource({ ino: file!.ino, attr }, { ino: file!.ino, attr: current })) fail("ZIP spool changed after sealing");
          return current;
        });
      },
      stream: (): ByteSource => (async function* () {
        for (let offset = 0; offset < size;) {
          const bytes = await ranges.read(offset, Math.min(scope.limits.chunkSize, size - offset));
          if (!bytes.length) fail("ZIP truncated spool");
          offset += bytes.length;
          yield bytes;
        }
      })(),
    };
  })();
  try { return await work; }
  catch (error) { await close(); throw error; }
}
