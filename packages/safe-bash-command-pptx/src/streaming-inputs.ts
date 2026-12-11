import { RetainedInputCatalog } from "./retained-input-catalog.js";
import { PagedStorage, PagedStorageCache } from "@poe-code/safe-fs/storage";
import { FsError, writeBytes, type ByteSink, type ByteSource, type CommandContext } from "safe-bash-contracts";
import { resolveFusePath, scopeFuseFileSystem, type FuseEntry } from "@poe-code/safe-fs/runtime-core";
import { pathOf } from "safe-bash-io-engine/internal";
import type { PackageWorkingStorage } from "safe-bash-presentation-engine/retained-package";

export interface PptxRetainedInput {
  readonly size: number;
  /** Returns at most 16 KiB. Sources expire when the invocation completes. */
  read(position: number, maximum: number, options: { readonly signal: AbortSignal }): Promise<Uint8Array>;
  stream(): ByteSource;
}

export interface PptxStreamingIO {
  readonly workingStorage: PackageWorkingStorage;
  readonly stdout: ByteSink;
  readonly stderr: ByteSink;
  /** Captures an immutable invocation-owned snapshot in caller safe-fs storage.
   * Reopening the same path replays that snapshot, including stdin. */
  openInput(path: string, maxBytes: number): Promise<PptxRetainedInput>;
}

export function sameRetainedIdentity(before: FuseEntry, after: FuseEntry): boolean {
  return before.ino === after.ino;
}

export function createPptxInputSession(context: CommandContext) {
  const { signal } = context;
  const fs = scopeFuseFileSystem(context.fs, () => {}, signal);
  const observations = new Map<string, { entry: FuseEntry; identity: FuseEntry }>();
  const directory = pathOf(context, context.env.TMPDIR || context.cwd);
  const workingStorage = Object.freeze({ fs, directory });
  const cache = new PagedStorageCache();
  const storage = new PagedStorage({ fs, cwd: directory, env: {}, signal }, undefined, cache);
  const sources = new Map<string, PptxRetainedInput>();
  const metadata = new PagedStorage({ fs, cwd: directory, env: {}, signal }, undefined, cache);
  const catalog = new RetainedInputCatalog(metadata, signal);
  const remember = (path: string, value: PptxRetainedInput) => { sources.delete(path); sources.set(path, value); if (sources.size > 128) sources.delete(sources.keys().next().value!); return value; };
  let pending: Promise<unknown> = Promise.resolve();
  let closed = false, closing: Promise<void> | undefined;
  const check = () => { signal.throwIfAborted(); if (closed) throw new FsError("EBADF"); };
  const close = () => {
    closed = true;
    return closing ??= pending.then(async () => { const results = await Promise.allSettled([storage.close(), metadata.close()]); results.push(...await Promise.allSettled([fs.destroy()])); sources.clear(); observations.clear(); for (const result of results) if (result.status === "rejected") throw result.reason; });
  };
  context.registerCleanup?.(close);
  function source(start: number, size: number): PptxRetainedInput {
    const retained: PptxRetainedInput = Object.freeze({ size,
      async read(position: number, maximum: number, options: { readonly signal: AbortSignal }) {
        check(); options.signal.throwIfAborted();
        if (!Number.isSafeInteger(position) || position < 0 || position > size || !Number.isSafeInteger(maximum) || maximum < 0) throw new FsError("EINVAL");
        const bytes = await storage.read(start + position, Math.min(maximum, 16384, size - position));
        check(); options.signal.throwIfAborted();
        return bytes;
      },
      async *stream() {
        for (let offset = 0; offset < size;) {
          const bytes = await retained.read(offset, 16384, { signal });
          offset += bytes.length;
          yield bytes;
        }
        check();
      }
    });
    return retained;
  }
  const io: PptxStreamingIO = Object.freeze({ workingStorage,
    stdout: { write: (chunk: Uint8Array) => writeBytes(context.stdout, chunk, signal) },
    stderr: { write: (chunk: Uint8Array) => writeBytes(context.stderr, chunk, signal) },
    openInput(path: string, maxBytes: number): Promise<PptxRetainedInput> {
      const work = pending.then(async () => {
        try {
          check();
          if (maxBytes !== Infinity && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) throw new FsError("EINVAL");
          const resolved = path === "-" ? "-" : pathOf(context, path);
          const cached = sources.get(resolved);
          if (cached) { if (cached.size > maxBytes) throw new FsError("EFBIG"); return remember(resolved, cached); }
          const saved = await catalog.get(resolved);
          if (saved) { if (saved.size > maxBytes) throw new FsError("EFBIG"); return remember(resolved, source(saved.start, saved.size)); }
          let sourceStart = 0;
          let retained: PptxRetainedInput;
          if (path === "-") {
            const start = storage.allocate(0);
            let size = 0;
            for await (const chunk of context.stdin) {
              check();
              if (!(chunk instanceof Uint8Array)) throw new FsError("EIO");
              if (chunk.length > maxBytes - size || !Number.isSafeInteger(size + chunk.length)) throw new FsError("EFBIG");
              for (let offset = 0; offset < chunk.length; offset += 16384) {
                check();
                const bytes = new Uint8Array(chunk.subarray(offset, offset + 16384));
                await storage.append(bytes);
                size += bytes.length;
              }
            }
            check();
            sourceStart = start; retained = source(start, size);
          } else {
            const entry = await resolveFusePath(fs, resolved, { signal, followFinal: false });
            const identity = await resolveFusePath(fs, resolved, { signal });
            const observed = identity.attr;
            if (observed.type !== "file" || observed.size < 0n || observed.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new FsError("EINVAL");
            if (observed.revision === undefined) throw new FsError("ENOTSUP");
            if (maxBytes !== Infinity && observed.size > BigInt(maxBytes)) throw new FsError("EFBIG");
            const size = Number(observed.size), start = storage.allocate(size);
            const fh = await fs.open(identity.ino, { access: "read", signal });
            let failed = false;
            try {
              for (let offset = 0; offset < size;) {
                check();
                const maximum = Math.min(16384, size - offset);
                const bytes = await fs.read(identity.ino, fh, BigInt(offset), maximum, { signal });
                if (!bytes.length) throw new FsError("EAGAIN");
                await storage.write(start + offset, bytes);
                offset += bytes.length;
              }
              const after = await fs.getattr(identity.ino, fh, { signal, expected: observed.revision });
              if (after.size !== observed.size) throw new FsError("EAGAIN");
              observations.set(resolved, { entry, identity });
              sourceStart = start; retained = source(start, size);
            } catch (error) { failed = true; throw error; }
            finally { await fs.release(identity.ino, fh).catch(error => { if (!failed) throw error; }); }
          }
          await catalog.put(resolved, { start: sourceStart, size: retained.size });
          return remember(resolved, retained);
        } catch (error) {
          signal.throwIfAborted();
          throw Object.assign(new Error("Input could not be read."), { code: error instanceof FsError && error.code === "EFBIG" ? "resource-limit"
            : error instanceof FsError && error.code === "EAGAIN" ? "stale-input" : "io-failure" });
        }
      });
      pending = work.then(() => undefined, () => undefined);
      return work;
    }
  });
  return { io, close,
    snapshot(path: string) { check(); return observations.get(path)?.entry; },
    *observations() { check(); for (const [path, observation] of observations) { check(); yield { path, ...observation }; } }
  };
}
