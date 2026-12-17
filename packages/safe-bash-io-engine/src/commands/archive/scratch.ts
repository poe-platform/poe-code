import { FsError, resolveFusePath, type FuseCreatedEntry, type ResolvedFusePath } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts";
import { archiveStorageContext, fail, type ArchiveLimits } from "./internal.js";
import { metadataKeyCacheSignals, type ArchiveMetadataFactory, type ArchiveMetadataSpool, type ArchiveReadSource } from "./metadata-types.js";

export interface ArchiveScratchScope {
  readonly context: CommandContext;
  readonly limits: ArchiveLimits;
  operation<Value>(action: () => Value | PromiseLike<Value>): Promise<Value>;
}

/** Small runs share a bounded memory pool. Spilled anonymous files cannot enter
 * archive directory snapshots or alias caller paths. */
export function createArchiveScratchFactory(scope: ArchiveScratchScope, parentPath: string): ArchiveMetadataFactory & { close(): Promise<void>; initialize(): Promise<void> } {
  const context = archiveStorageContext(scope.context);
  const { fs } = context;
  const controller = new AbortController();
  const factorySignal = AbortSignal.any([context.signal, controller.signal]);
  const active = new Set<() => Promise<void>>();
  // Cap the entire factory, even when callers leave limits unset. Reserve half
  // the input budget for owned read results alongside retained scratch pages.
  const memoryLimit = Math.min(scope.limits.chunkSize, scope.limits.maxBufferedFileBytes, Math.floor(scope.limits.maxInputMemoryBytes / 2));
  const pageSize = Math.min(1024, memoryLimit);
  let buffered = 0;
  let parent: ResolvedFusePath | undefined;
  let initializing: Promise<void> | undefined;
  const initialize = (): Promise<void> => initializing ??= (async () => {
    factorySignal.throwIfAborted();
    if (!fs.createAnonymous || !fs.write) fail("ZIP metadata requires anonymous retained scratch storage");
    parent = await resolveFusePath(fs, parentPath, { signal: factorySignal });
    factorySignal.throwIfAborted();
    if (parent.attr.type !== "directory") fail("ZIP scratch parent is not a directory");
  })();
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (!closing) {
      controller.abort(new Error("ZIP scratch factory is closed"));
      closing = Promise.resolve().then(async () => {
        await initializing?.catch(() => {});
        const results = await Promise.allSettled([...active].map(close => close()));
        try { await parent?.forget(); } catch (reason) { results.push({ status: "rejected", reason }); }
        parent = undefined;
        const errors = results.filter(result => result.status === "rejected").map(result => result.reason);
        if (errors.length === 1) throw errors[0];
        if (errors.length) throw new AggregateError(errors, "ZIP scratch cleanup failed");
      });
    }
    return closing;
  };
  context.registerCleanup?.(close);
  const create = async (): Promise<ArchiveMetadataSpool> => {
    await initialize();
    factorySignal.throwIfAborted();
    const runController = new AbortController();
    const signal = AbortSignal.any([factorySignal, runController.signal]);
    let file: FuseCreatedEntry | undefined;
    let tail = Promise.resolve();
    let ending: Promise<void> | undefined;
    let sealed = false;
    let size = 0;
    const pages: Uint8Array[] = [];
    const clearPages = () => { buffered -= pages.length * pageSize; pages.length = 0; };
    const retire = (): Promise<void> => {
      if (!ending) {
        runController.abort(new Error("ZIP scratch is closed"));
        ending = Promise.resolve().then(async () => {
          await tail;
          try {
            if (file) {
              try { await fs.release(file.ino, file.fh); }
              finally { await fs.forget(file.ino, 1); file = undefined; }
            }
          } finally { clearPages(); active.delete(retire); }
        });
      }
      return ending;
    };
    active.add(retire);
    const operation = async <Value>(action: () => Promise<Value>): Promise<Value> => {
      signal.throwIfAborted();
      const pending = tail.then(() => scope.operation(async () => {
        signal.throwIfAborted();
        return action();
      }));
      tail = pending.then(() => {}, () => {});
      return pending;
    };
    const write = async (bytes: Uint8Array, position: number) => {
      for (let offset = 0; offset < bytes.length;) {
        signal.throwIfAborted();
        const chunk = bytes.subarray(offset, offset + scope.limits.chunkSize);
        const count = await fs.write!(file!.ino, file!.fh, BigInt(position + offset), chunk, { signal });
        if (!Number.isSafeInteger(count) || count <= 0 || count > chunk.length) fail("ZIP invalid scratch write");
        offset += count;
      }
    };
    return {
      async append(bytes: Uint8Array) {
        if (sealed) fail("ZIP scratch is sealed");
        await operation(async () => {
          if (bytes.length > Number.MAX_SAFE_INTEGER - size) fail("ZIP metadata scratch size overflow");
          if (!bytes.length) return;
          const needed = pageSize ? Math.ceil((size + bytes.length) / pageSize) - pages.length : Infinity;
          if (!file && pageSize && needed * pageSize <= memoryLimit - buffered) {
            for (let index = 0; index < needed; index++) { pages.push(new Uint8Array(pageSize)); buffered += pageSize; }
            for (let offset = 0; offset < bytes.length;) {
              const position = size + offset;
              const count = Math.min(bytes.length - offset, pageSize - position % pageSize);
              pages[Math.floor(position / pageSize)]!.set(bytes.subarray(offset, offset + count), position % pageSize);
              offset += count;
            }
          } else {
            if (!file) {
              file = await fs.createAnonymous!(parent!.ino, 0o600, { signal });
              signal.throwIfAborted();
              for (let index = 0; index < pages.length; index++) await write(pages[index]!.subarray(0, Math.min(pageSize, size - index * pageSize)), index * pageSize);
              clearPages();
            }
            await write(bytes, size);
          }
          size += bytes.length;
        });
      },
      async finish(): Promise<ArchiveReadSource> {
        if (sealed) fail("ZIP scratch is sealed");
        sealed = true;
        return operation(async () => {
          if (!file) return { size, read: (offset, length) => operation(async () => {
            if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || offset > size || length < 0) fail("ZIP invalid scratch range");
            const bytes = new Uint8Array(Math.min(length, size - offset, scope.limits.chunkSize));
            for (let copied = 0; copied < bytes.length;) {
              const position = offset + copied;
              const count = Math.min(bytes.length - copied, pageSize - position % pageSize);
              bytes.set(pages[Math.floor(position / pageSize)]!.subarray(position % pageSize, position % pageSize + count), copied);
              copied += count;
            }
            return bytes;
          }) };
          await fs.flush?.(file!.ino, file!.fh, { signal });
          const stat = await fs.getattr(file!.ino, file!.fh, { signal });
          const validate = async () => {
            const current = await fs.getattr(file!.ino, file!.fh, stat.revision === undefined ? { signal } : { signal, expected: stat.revision }).catch(error => {
              signal.throwIfAborted();
              if (stat.revision !== undefined && error instanceof FsError && error.code === "EAGAIN") fail("ZIP scratch changed after sealing");
              throw error;
            });
            if (current.type !== "file" || current.size !== BigInt(size)
              || (current.revision === undefined) !== (stat.revision === undefined) || current.mtimeNs !== stat.mtimeNs
              || current.ctimeNs !== stat.ctimeNs) fail("ZIP scratch changed after sealing");
          };
          await validate();
          return { size, read: (offset, length) => operation(async () => {
            if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || offset > size || length < 0) fail("ZIP invalid scratch range");
            const maximum = Math.min(length, size - offset, scope.limits.chunkSize);
            if (!maximum) return new Uint8Array();
            await validate();
            const bytes = await fs.read(file!.ino, file!.fh, BigInt(offset), maximum, { signal });
            await validate();
            if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > maximum) fail("ZIP invalid scratch read");
            return bytes;
          }) };
        });
      },
      close: retire,
    };
  };
  // The shell's owning frame survives input-budget context copies. Unknown
  // hosts keep normal reads, as do finite work, memory and filesystem budgets.
  const runtime = scope.context as CommandContext & {
    readonly _self?: { readonly _hasInfiniteFsOpsLimit?: boolean };
    readonly _hasInfiniteFsOpsLimit?: boolean;
  };
  if ((runtime._self ?? runtime)._hasInfiniteFsOpsLimit === true && !context.memoryBudget
    && scope.limits.maxPatternSteps === Infinity && scope.limits.maxInputMemoryBytes === Infinity
    && scope.limits.maxBufferedFileBytes === Infinity) metadataKeyCacheSignals.set(create, factorySignal);
  return Object.assign(create, { close, initialize });
}
