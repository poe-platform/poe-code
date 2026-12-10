import { FsError, resolveFusePath, type FuseCreatedEntry, type ResolvedFusePath } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts";
import { archiveStorageContext, fail, type ArchiveLimits } from "./internal.js";
import type { ArchiveMetadataFactory, ArchiveMetadataSpool, ArchiveReadSource } from "./metadata-types.js";

export interface ArchiveScratchScope {
  readonly context: CommandContext;
  readonly limits: ArchiveLimits;
  operation<Value>(action: () => Value | PromiseLike<Value>): Promise<Value>;
}

/** Anonymous retained files cannot enter archive directory snapshots or alias
 * caller paths. Each run owns one inode lookup and one read/write handle. */
export function createArchiveScratchFactory(scope: ArchiveScratchScope, parentPath: string): ArchiveMetadataFactory & { close(): Promise<void>; initialize(): Promise<void> } {
  const context = archiveStorageContext(scope.context);
  const { fs } = context;
  const controller = new AbortController();
  const factorySignal = AbortSignal.any([context.signal, controller.signal]);
  const active = new Set<() => Promise<void>>();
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
          } finally { active.delete(retire); }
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
    try {
      await operation(async () => {
        file = await fs.createAnonymous!(parent!.ino, 0o600, { signal });
        signal.throwIfAborted();
      });
      return {
        async append(bytes: Uint8Array) {
          if (sealed) fail("ZIP scratch is sealed");
          await operation(async () => {
            if (bytes.length > Number.MAX_SAFE_INTEGER - size) fail("ZIP metadata scratch size overflow");
            for (let offset = 0; offset < bytes.length;) {
              signal.throwIfAborted();
              const chunk = bytes.subarray(offset, offset + scope.limits.chunkSize);
              const count = await fs.write!(file!.ino, file!.fh, BigInt(size + offset), chunk, { signal });
              if (!Number.isSafeInteger(count) || count <= 0 || count > chunk.length) fail("ZIP invalid scratch write");
              offset += count;
            }
            size += bytes.length;
          });
        },
        async finish(): Promise<ArchiveReadSource> {
          if (sealed) fail("ZIP scratch is sealed");
          sealed = true;
          return operation(async () => {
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
    } catch (error) {
      try { await retire(); } catch (cleanupError) { throw new AggregateError([error, cleanupError], "ZIP scratch acquisition and cleanup failed"); }
      throw error;
    }
  };
  return Object.assign(create, { close, initialize });
}
